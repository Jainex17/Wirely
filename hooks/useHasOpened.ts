import { useState } from "react";

/**
 * True from the first time `isOpen` is. A dialog mounted on it loads its code
 * only once someone opens it, and stays mounted to play its closing animation.
 */
export const useHasOpened = (isOpen: boolean) => {
  const [hasOpened, setHasOpened] = useState(isOpen);
  if (isOpen && !hasOpened) setHasOpened(true);
  return hasOpened;
};
