import { sessionsList, sessionsSave } from "@/lib/server/api";
import { route } from "@/lib/server/route";

export const dynamic = "force-dynamic";
export const GET = route(sessionsList);
export const POST = route(sessionsSave);
