import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import { functions } from "@/inngest/functions";

export const runtime = "nodejs";
// Generation and export steps can take a while on serverless hosts.
export const maxDuration = 300;

/**
 * Inngest endpoint (JOBS_DRIVER=inngest). Inngest Cloud verifies requests
 * with INNGEST_SIGNING_KEY; the inline driver never calls this route.
 */
export const { GET, POST, PUT } = serve({ client: inngest, functions, signingKey: process.env.INNGEST_SIGNING_KEY });
