import type { Metadata } from "next";
import AuthCard from "@/app/(app)/login/AuthCard";

export const metadata: Metadata = {
  title: "Sign up | Wirely",
  description: "Create a Wirely account and connect your coding agent.",
};

/** A static page. proxy.ts sends a visitor who is already signed in on to the app. */
export default function SignUpPage() {
  return <AuthCard mode="sign-up" />;
}
