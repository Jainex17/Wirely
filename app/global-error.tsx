"use client";

import { useEffect } from "react";
import { logger } from "@/lib/logger";

/** Plain buttons: this file ships on every page, and the Button component would bring its styling libraries along. */
const BUTTON = "h-9 rounded-md px-4 text-sm font-medium";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    logger.error("app_global_error_boundary", { error, digest: error.digest });
  }, [error]);

  return (
    <html lang="en" className="dark">
      <body className="bg-background text-foreground">
        <main className="flex min-h-screen items-center justify-center p-6">
          <div className="max-w-lg rounded-lg border border-border bg-card p-6 text-center">
            <h1 className="text-xl font-semibold">Critical error</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              A critical application error occurred. Try resetting the error or
              reloading the app.
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <button type="button" className={`${BUTTON} border border-border`} onClick={() => reset()}>
                Reset
              </button>
              <button
                type="button"
                className={`${BUTTON} bg-primary text-primary-foreground`}
                onClick={() => window.location.reload()}
              >
                Reload
              </button>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}

