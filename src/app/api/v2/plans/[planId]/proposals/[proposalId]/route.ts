import { methodRead } from "../../../../../../../lib/server/method-api.ts";
import { route } from "../../../../../../../lib/server/route.ts";

export const dynamic = "force-dynamic";
export const GET = route(methodRead("proposal"));
