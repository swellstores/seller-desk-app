import { after } from "next/server";
import { workFor } from "@/lib/admin";
import { adminContext, backendOf, fail, handle, json, readJson } from "@/lib/swell";
import { finishAfterAnswer } from "../../../../../functions/lib/lock";

finishAfterAnswer(after);

type Params = { params: Promise<{ path: string[] }> };

const answer = (method: "GET" | "POST") => (request: Request, { params }: Params) =>
  handle(async () => {
    // before anything else: only a store user, opened from their own dashboard, sees or changes any of this
    const { context, user } = await adminContext(request);
    const found = workFor(method, (await params).path);
    if (!found) return fail("Not found", 404);
    const body = method === "POST" ? await readJson(request) : {};
    const result = await found.work({ swell: backendOf(context), context, user, query: new URL(request.url).searchParams, body, now: Date.now() }, found.id);
    if (result === null) return fail("This no longer exists.", 404);
    return json(result);
  });

export const GET = answer("GET");
export const POST = answer("POST");
