import { useSyncExternalStore } from "react";

const subscribe = (changed: () => void) => {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
};

/// The display's pixels per CSS pixel, which moves with the window.
export const useHighDensity = () => useSyncExternalStore(subscribe, () => window.devicePixelRatio || 1);
