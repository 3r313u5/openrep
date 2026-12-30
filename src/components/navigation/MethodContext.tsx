"use client";

import { createContext, useContext } from "react";
import type { MethodClient, MethodState } from "@/lib/method-client/types";
import type { useNavigation } from "./useNavigation";

type Navigation = ReturnType<typeof useNavigation>;
export type MethodWorkspace = Pick<Navigation, "view" | "target" | "bindBack"> & {
  client: MethodClient;
  state: MethodState;
  go: (next: Navigation["view"], anchor?: string) => void;
};
export const MethodContext = createContext<MethodWorkspace | null>(null);

/** El Workspace mantiene la suscripción aunque se oculte una vista. */
export function useMethod(): MethodWorkspace {
  const value = useContext(MethodContext);
  if (!value) throw new Error("Falta el espacio de trabajo verificado.");
  return value;
}
