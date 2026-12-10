import { Inngest } from "inngest";

export const inngest = new Inngest({ id: "atelier", eventKey: process.env.INNGEST_EVENT_KEY });
