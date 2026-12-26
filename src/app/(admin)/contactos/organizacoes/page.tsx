import { redirect } from "next/navigation";

/** The organisations list is a tab of `/contactos`; this path only sends there. */
export default function OrganizacoesPage() {
  redirect("/contactos?tab=organizacoes");
}
