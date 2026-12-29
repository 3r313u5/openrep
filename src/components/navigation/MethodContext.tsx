"use client";

import { createContext, useContext } from "react";
import type { MethodClient, MethodState } from "@/lib/method-client/types";
import type { useNavigation } from "./useNavigation";

export type MethodWorkspace = ReturnType<typeof useNavigation> & { client: MethodClient; state: MethodState };
export const MethodContext = createContext<MethodWorkspace | null>(null);

/** El Workspace mantiene la suscripción aunque se oculte una vista. */
export function useMethod(): MethodWorkspace {
  const value = useContext(MethodContext);
  if (!value) throw new Error("Falta el espacio de trabajo verificado.");
  return value;
}
