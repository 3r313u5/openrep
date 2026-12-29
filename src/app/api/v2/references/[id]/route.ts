import { methodRead, methodWrite } from "../../../../../lib/server/method-api.ts";
import { route } from "../../../../../lib/server/route.ts";

export const dynamic = "force-dynamic";
export const GET = route(methodRead("references"));
export const PUT = route(methodWrite("PUT /references/{id}"));
export const DELETE = route(methodWrite("DELETE /references/{id}"));
