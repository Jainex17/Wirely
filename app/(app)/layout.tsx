import { ClerkProvider } from "@clerk/nextjs";
import { Toaster } from "@/components/ui/sonner";

// The headings on /login and /sign-up. Every other step keeps Clerk's wording.
const AUTH_COPY = {
  socialButtonsBlockButton: "Continue with {{provider|titleize}}",
  signIn: {
    start: {
      title: "Welcome back.",
      subtitle: "The design canvas for your coding agent. Sign in to your projects.",
      actionText: "No account yet?",
      actionLink: "Sign up",
    },
  },
  signUp: {
    start: {
      title: "Create your account.",
      subtitle: "Connect your coding agent and start designing. Free, with no credits.",
      actionText: "Already have an account?",
      actionLink: "Sign in",
    },
  },
};

/**
 * Every page that signs a user in or needs one signed in. A new page that uses
 * Clerk, or raises a toast, goes under app/(app).
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <ClerkProvider
      signInUrl={process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL ?? "/login"}
      signUpUrl="/sign-up"
      localization={AUTH_COPY}
    >
      {children}
      <Toaster />
    </ClerkProvider>
  );
}
