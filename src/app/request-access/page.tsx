import { redirect } from "next/navigation";

export default function RequestAccessRedirectPage() {
  redirect("/get-started");
}
