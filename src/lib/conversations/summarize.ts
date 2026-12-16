import Anthropic from "@anthropic-ai/sdk";
import { SHEET_ROSTER } from "@/lib/workbook/roster";

/** Reads a whole booking thread and extracts where it actually stands.
 *
 * The thing this must get right is that a negotiation is a SEQUENCE. The
 * first attempt at a booking tracker collapsed each thread to its newest
 * message and lost the deal: Carey Eyer's opening message held the venue,
 * the dates, the two 50-minute sets and the workshop, and his last message
 * was "Let's do it!" -- which, read alone, looked like a contentless reply
 * to a $3,000 figure from earlier in the thread, when it was actually
 * accepting Jayme's $3,500 counter that Mailflow had never captured.
 *
 * The first fix for that over-corrected and is worth recording, because
 * the failure looked like a model problem and was not. The rule said: if
 * the closing message assents without naming a figure, report null. Carey's
 * closing message is "Let's do it!", so the model dutifully threw away the
 * $3,500 as well -- the whole board came back with no Confirmed deals and
 * the count of threads carrying a fee wandered between runs, because the
 * instruction and the obvious reading disagreed.
 *
 * The rule now says what was actually meant: an assent agrees to the most
 * recent figure before it, so resolve that one. Null is for threads where
 * no figure was ever named. "Don't quote a stale number" and "don't
 * discard a known one" are both required; only stating the first produced
 * a tracker that silently unpriced its best deals.
 */

let client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

export type ThreadMessage = {
  direction: "inbound" | "outbound";
  from: string;
  sentAt: string;
  subject: string | null;
  body: string | null;
};

export type ThreadSummary = {
  gist: string;
  next_action: string;
  fee_amount: number | null;
  fee_note: string | null;
  artist: string | null;
  venue: string | null;
  is_agreed: boolean;
  is_small: boolean;
  /** The booking-sheet reading of the thread -- see src/lib/workbook/tick.ts. */
  sheet_artists: string[];
  sheet_dates: { start: string; end: string | null; kind: string; artist: string | null }[];
  sheet_window: string | null;
  sheet_interest: string;
  sheet_routing_area: string | null;
  sheet_note: string;
  /** The roster artist sheet_note's terms belong to, or null when they apply to every artist named. */
  sheet_note_artist: string | null;
  /** Terse next step for the sheet ("answer tech Qs"), "" if none. */
  sheet_next: string;
  /** Where the venue is, only when the thread states it or the venue is unambiguous. */
  venue_city: string | null;
  venue_state: string | null;
  /** Durable facts about the venue itself, merged into the contact's notes (venueFacts.ts). */
  venue_facts: string[];
  /** Main-room capacity the venue stated (largest typical audience), else null. */
  capacity: number | null;
  /** Smallest separate performance space, when the venue has more than one; else null. */
  capacity_min: number | null;
};

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "gist", "next_action", "fee_amount", "fee_note", "artist", "venue", "is_agreed", "is_small",
    "sheet_artists", "sheet_dates", "sheet_window", "sheet_interest", "sheet_routing_area", "sheet_note", "sheet_note_artist", "sheet_next", "venue_city", "venue_state", "venue_facts", "capacity", "capacity_min",
  ],
  properties: {
    gist: {
      type: "string",
      description:
        "One sentence, max 200 characters, on where this got left. Name the concrete things: dates, number of sets, what was offered, what was asked. Written so Jayme can pick the thread back up without reopening it.",
    },
    next_action: {
      type: "string",
      description:
        "The single next thing to do, max 100 characters, phrased as an instruction (e.g. 'Send contract', 'Reply with August dates'). Empty string if the ball is genuinely not in his court.",
    },
    fee_amount: {
      type: ["number", "null"],
      description:
        "The CURRENT fee figure in USD, if one is live. A figure that a closing assent is agreeing to counts as named -- resolve it from the message before. Null only when no figure appears in the thread at all, when the only figures are a range or guide price, or when the last one named was rejected outright. Never carry forward a figure that a later counter superseded.",
    },
    fee_note: {
      type: ["string", "null"],
      description:
        "Short free text for anything the number alone misses: a range, a door split, 'plus lodging', or which side named it.",
    },
    artist: {
      type: ["string", "null"],
      description: "The artist or band this thread is about, if one is named. Null if it is a general roster conversation.",
    },
    venue: {
      type: ["string", "null"],
      description: "The venue, festival or presenting organization, as they refer to it.",
    },
    is_agreed: {
      type: "boolean",
      description:
        "True when both sides have settled on playing: a fee accepted by both, a date agreed, or a contract sent or signed. Contracting still being outstanding does NOT make it untrue -- that is precisely the state this is meant to catch. An enthusiastic 'we'd love to have you' with no figure and no date is NOT agreed, and neither is a venue saying its own calendar is full.",
    },
    is_small: {
      type: "boolean",
      description:
        "True when this is worth under about $1,000, or is a door split, or is a rental rather than a fee. Jayme does not want these in his eyeline.",
    },
    // The fields below feed the artist workbooks in the booking spreadsheet.
    sheet_artists: {
      type: "array",
      items: { type: "string", enum: [...SHEET_ROSTER] },
      description:
        "Roster artists the VENUE has shown interest in, or that a specific offer or date is about. If Jayme's pitch was about one artist only (e.g. subject 'The Little Mercies X ...') and the venue replied with interest, include that artist. For a whole-roster pitch, only artists the venue singled out, or that Jayme offered for a specific date the venue engaged with -- not every artist listed. Sam Reider & the Human Hands is 'Sam Reider'. Empty if the venue is interested in the roster generally.",
    },
    sheet_dates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["start", "end", "kind", "artist"],
        properties: {
          start: { type: "string", description: "YYYY-MM-DD" },
          end: { type: ["string", "null"], description: "YYYY-MM-DD for a multi-day run, else null" },
          kind: {
            type: "string",
            enum: ["confirmed", "hold", "offered", "asked_about", "declined"],
            description:
              "confirmed: this venue booked it. hold: this venue is holding it. offered: the VENUE proposed or said it has this date open. asked_about: Jayme proposed or asked about it and the venue hasn't said yes or no. declined: the venue said it can't do this date or turned it down. A date the pitch names as a show at ANOTHER venue (the anchor, e.g. 'booked at Blue Waters Aug 7-8') is never this venue's date: leave it out.",
          },
          artist: {
            anyOf: [{ type: "string", enum: [...SHEET_ROSTER] }, { type: "null" }],
            description: "Which roster artist this date is for, when the thread ties it to one. Null if the date is for the venue generally.",
          },
        },
      },
      description:
        "Specific calendar dates on the table for a performance (festival dates, a requested night, an offered date). Only dates someone actually wrote. Not follow-up dates or deadlines. A venue's season or series calendar sent for reference (its full list of concert nights) is not on the table: leave it out unless the venue says a particular night is open for one of our artists. Dates offered for an artist who then passed don't carry over to other artists the venue asks about later. Dates without a year mean the next occurrence after the message was sent.",
    },
    sheet_window: {
      type: ["string", "null"],
      description: "When it could happen if there is no specific date, in a few words: 'spring 2027', 'late 2027', '2027-28 season'. Null if nothing was said.",
    },
    sheet_interest: {
      type: "string",
      enum: ["specific_date", "artist_no_date", "if_routing", "general_roster", "talk_later", "declined"],
      description:
        "specific_date: a date or dates are on the table. artist_no_date: interested in a named artist, no date yet. if_routing: interested only if an artist is touring nearby. general_roster: likes the roster, nothing specific. talk_later: asked to reconnect at a later time. declined: not interested / passed.",
    },
    sheet_routing_area: {
      type: ["string", "null"],
      description: "For if_routing: the place routing has to pass, as they put it ('Chicago', 'BC / Golden'). Else null.",
    },
    capacity: {
      type: ["integer", "null"],
      description: "Capacity of the venue's LARGEST performance space as the venue stated it (seats, or standing if that's all they gave). Null if not stated. Never estimate.",
    },
    capacity_min: {
      type: ["integer", "null"],
      description: "If the venue mentioned more than one performance space (e.g. a 1,200-seat hall and a 200-cap black box), the capacity of the SMALLEST one. Null if only one space or none stated.",
    },
    venue_facts: {
      type: "array",
      items: { type: "string" },
      description:
        "Hard, general facts about the VENUE or PRESENTER itself that would still be true for any artist next year. Terse fragments, not sentences, under 40 characters each, at most 6, most important first. Good: '120 cap', 'Rentals only', 'Summer series only (late May–Aug)', 'Festival mid-July', 'Classical only', 'Local acts only', 'Budget $1.5–4k incl. travel', '60/40 split', 'No accommodations', 'Hosted housing', 'Books Nov–Jan'. Only these kinds: capacity, venue type or limits (rentals only, classical only, local acts only), season or festival timing, typical budget or deal type, housing. Skip anything specific to one offer, date or artist, staff names, location, operational minutiae (door staff, set lengths) and the conversation's state. Empty array if none.",
    },
    sheet_note: {
      type: "string",
      description: "Jayme's booking-sheet note: decision facts only, as terse fragments joined by ' · ', never a sentence, max 50 characters. Money first, and say whether it is an OFFER (the venue named the figure), a QUOTE (Jayme named it, not yet accepted), AGREED, or a range/budget. Then at most one deal-shaping fact (co-bill, door deal, workshop incl., small budget, needs tour). No people's names, no venue name, no dates, no artist names. Good: '$600 offer', '$3500 agreed', '$6000 quote', 'Budget $1.5–4k', '70/30 door · co-bill', 'No fee yet · small budget'. Empty string if nothing decision-relevant.",
    },
    sheet_note_artist: {
      type: ["string", "null"],
      description: "When the thread discusses more than one roster artist and the money/terms in sheet_note belong to only one of them, that artist's name exactly as in sheet_artists (e.g. '$3500 agreed' was for The Little Mercies while another artist is only on hold). Null when sheet_note is empty, when only one artist is discussed, or when the terms apply to every artist named. sheet_note and sheet_next must then describe only that artist's deal.",
    },
    sheet_next: {
      type: "string",
      description: "The single next step on this deal, 2–5 words, no names, no sentence. Good: 'answer tech Qs', 'send contract', 'await offer', 'pick dates', 'chase reply'. Empty string if nothing is pending.",
    },
    venue_city: {
      type: ["string", "null"],
      description: "City where the venue or event is, ONLY if a message states it (signature, address, 'here in Asheville') or the venue is a well-known institution whose city is unambiguous. Null otherwise. Never guess from an area code or the person's home.",
    },
    venue_state: {
      type: ["string", "null"],
      description: "Two-letter US state or Canadian province code for venue_city (e.g. 'CA', 'ON'), or the country name if outside US/Canada. Null when venue_city is null.",
    },
  },
} as const;

function systemPrompt(): string {
  return [
    "You read booking-enquiry email threads for a music booking agency and report where each one stands.",
    "",
    "Jayme Stone runs the agency. Messages marked OUTBOUND are his; INBOUND are the venue's.",
    "",
    "Rules:",
    "1. Read every message in order. The deal terms are often stated once, early, and never repeated.",
    "2. A thread is a negotiation. The last message is rarely the whole story.",
    "3. When the final message is an assent with no number in it ('let's do it', 'that works'), it is agreeing to the MOST RECENT figure named before it. Report that figure. Do not report an older figure that one superseded, and do not report null -- the agreed number is known, it is just stated one message earlier.",
    "4. Use null for fee_amount only when no figure has been named anywhere in the thread, when the only figures are a range or a guide price, or when the last figure named was explicitly rejected without a counter.",
    "5. Report only what the messages say. Never infer a fee, a date or a capacity that nobody wrote.",
    "6. The gist is for someone who has read this thread before and needs to recall it in one line. Concrete nouns, not 'they are interested'.",
  ].join("\n");
}

/** Caps per message so one long quoted history can't crowd out the early
 * messages, which are usually where the terms are. */
const PER_MESSAGE_CHARS = 2500;
const MAX_MESSAGES = 30;

/** Opus is the default because of the fee-reconciliation reasoning the
 * header describes, not because extraction needs it. The env override
 * exists so a cheaper model can be swapped in without a deploy once
 * compareModels.test.ts shows it agrees on the figures that matter --
 * fee_amount and is_agreed are what the board is actually judged on. */
const DEFAULT_MODEL = process.env.SUMMARIZER_MODEL ?? "claude-opus-5";

function renderThread(messages: ThreadMessage[]): string {
  // Oldest first: the model is being asked to follow a sequence, so it
  // should read it in the order it happened.
  const ordered = [...messages].sort((a, b) => a.sentAt.localeCompare(b.sentAt));
  // When a thread is longer than the cap, keep the OLDEST and the NEWEST
  // rather than a plain head or tail -- the terms live at the start and the
  // current state lives at the end; the repetitive middle is what to drop.
  const kept =
    ordered.length <= MAX_MESSAGES
      ? ordered
      : [...ordered.slice(0, MAX_MESSAGES / 2), ...ordered.slice(-MAX_MESSAGES / 2)];

  return kept
    .map((m, i) => {
      const tag = m.direction === "outbound" ? "OUTBOUND (Jayme)" : "INBOUND (venue)";
      const body = (m.body ?? "").slice(0, PER_MESSAGE_CHARS);
      return `--- message ${i + 1} · ${tag} · ${m.sentAt} · from ${m.from}\nSubject: ${m.subject ?? ""}\n\n${body}`;
    })
    .join("\n\n");
}

export async function summarizeThread(
  messages: ThreadMessage[],
  opts: { model?: string } = {},
): Promise<ThreadSummary> {
  if (messages.length === 0) throw new Error("summarizeThread: no messages");

  // Short timeout and no retries for the same reason the reply classifier
  // has them: cron-job.org kills the whole function at 30 seconds, so a
  // single hung call must not take the rest of the batch down with it.
  // This thread is simply re-summarised on the next tick.
  const response = await getClient().messages.create(
    {
      model: opts.model ?? DEFAULT_MODEL,
      max_tokens: 2048,
      system: systemPrompt(),
      // Medium, not low. Raised while chasing the unpriced-deal bug above,
      // which turned out to be the contradictory prompt rule rather than
      // effort -- so this is not what fixed it, and the note is here so
      // nobody re-derives that. Kept anyway: reconciling which of several
      // figures is still live across a negotiation is reasoning, not
      // extraction, and low was visibly unstable on the same input.
      // Per-tick cost is bounded by the batch size and the deadline.
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content: renderThread(messages) }],
    },
    { timeout: 20000, maxRetries: 0 },
  );

  const textBlock = response.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") throw new Error("No text response from summarizer");
  return JSON.parse(textBlock.text) as ThreadSummary;
}
