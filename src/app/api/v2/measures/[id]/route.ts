import { methodRead, methodWrite } from "../../../../../lib/server/method-api.ts";
import { route } from "../../../../../lib/server/route.ts";

export const dynamic = "force-dynamic";
export const GET = route(methodRead("measures"));
export const PUT = route(methodWrite("PUT /measures/{id}"));
export const DELETE = route(methodWrite("DELETE /measures/{id}"));
