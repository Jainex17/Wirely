import type { Metadata } from "next";
import AuthCard from "./AuthCard";

export const metadata: Metadata = {
  title: "Login | Wirely",
  description: "Sign in to Wirely to create and manage projects.",
};

/** A static page. proxy.ts sends a visitor who is already signed in on to the app. */
export default function LoginPage() {
  return <AuthCard mode="sign-in" />;
}
