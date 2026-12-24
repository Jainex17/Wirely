"use client";

import { useEffect } from "react";
import { logger } from "@/lib/logger";

/** Plain buttons: this file ships on every page, and the Button component would bring its styling libraries along. */
const BUTTON = "h-9 rounded-md px-4 text-sm font-medium";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    logger.error("app_error_boundary", { error, digest: error.digest });
  }, [error]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <div className="max-w-lg rounded-lg border border-border bg-card p-6 text-center">
        <h1 className="text-xl font-semibold text-foreground">
          Something went wrong
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The app hit an unexpected error. Try again or reload the page.
        </p>
        <div className="mt-4 flex justify-center gap-2">
          <button type="button" className={`${BUTTON} border border-border`} onClick={() => reset()}>
            Try again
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
  );
}

