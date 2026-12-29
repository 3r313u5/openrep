import { methodRead, methodWrite } from "../../../../../../lib/server/method-api.ts";
import { route } from "../../../../../../lib/server/route.ts";

export const dynamic = "force-dynamic";
export const GET = route(methodRead("draft"));
export const PUT = route(methodWrite("PUT /plans/{planId}/draft"));
