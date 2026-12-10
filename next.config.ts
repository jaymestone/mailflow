import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The reply drafter reads its playbook and examples from docs/ at run time
  // (src/lib/drafting/prompt.ts); it runs inside the reply cron.
  outputFileTracingIncludes: {
    "/api/cron/reply": ["./docs/reply-playbook.md", "./docs/reply-examples.json", "./docs/venue-history.json"],
  },
};

export default nextConfig;
