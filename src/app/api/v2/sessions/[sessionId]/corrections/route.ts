import { methodWrite } from "../../../../../../lib/server/method-api.ts";
import { route } from "../../../../../../lib/server/route.ts";

export const dynamic = "force-dynamic";
export const POST = route(methodWrite("POST /sessions/{sessionId}/corrections"));
