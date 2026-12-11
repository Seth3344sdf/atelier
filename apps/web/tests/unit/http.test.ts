import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { z } from "zod";
import { parseBody, parseForm, route } from "@/lib/http";

const post = (body: BodyInit, type: string) =>
  new NextRequest("http://localhost/api/x", { method: "POST", body, headers: { "content-type": type } });

describe("request parsing", () => {
  const formRoute = route(async (req) => {
    const form = await parseForm(req);
    return Response.json({ n: [...form.keys()].length });
  });
  const jsonRoute = route(async (req) => Response.json(await parseBody(req, z.object({ a: z.number() }))));

  it("answers 400, not 500, when an upload isn't multipart", async () => {
    const res = await formRoute(post(JSON.stringify({ a: 1 }), "application/json"), undefined);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad_request", message: "Body must be multipart/form-data" });
  });

  it("reads a real multipart form", async () => {
    const fd = new FormData();
    fd.append("file", new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }), "a.png");
    const res = await formRoute(new NextRequest("http://localhost/api/x", { method: "POST", body: fd }), undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ n: 1 });
  });

  it("answers 400 for malformed JSON and for schema mismatches", async () => {
    expect((await jsonRoute(post("{nope", "application/json"), undefined)).status).toBe(400);
    expect((await jsonRoute(post(JSON.stringify({ a: "x" }), "application/json"), undefined)).status).toBe(400);
    expect((await jsonRoute(post(JSON.stringify({ a: 2 }), "application/json"), undefined)).status).toBe(200);
  });
});
