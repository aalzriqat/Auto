"use client";

import { createContext, useContext } from "react";
import type { FeeInputLimits } from "./types";

/** The panel provides the server's field-length limits; the forms that cap an input read them. */
export const FeeInputLimitsContext = createContext<FeeInputLimits | null>(null);

export function useFeeInputLimits(): FeeInputLimits {
  const limits = useContext(FeeInputLimitsContext);
  if (limits === null) {
    throw new Error(
      "useFeeInputLimits must be used inside a FeeInputLimitsContext provider",
    );
  }
  return limits;
}
