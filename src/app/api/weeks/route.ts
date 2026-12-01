import { weeksList, weeksSave } from "@/lib/server/api";
import { route } from "@/lib/server/route";

export const dynamic = "force-dynamic";
export const GET = route(weeksList);
export const PUT = route(weeksSave);
