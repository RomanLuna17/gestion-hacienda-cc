// Puerto de entrega de correo. El adaptador nunca recibe contraseñas ni hashes.
// ACCEPTED significa aceptado por SMTP, no lectura ni entrega final al destinatario.
export type AccountMail =
  | {
      readonly kind: "INVITATION" | "VERIFY_EMAIL" | "RESET_PASSWORD";
      readonly to: string;
      readonly token: string;
      readonly expiresAt: Date;
    }
  | { readonly kind: "PASSWORD_RESET_NOTICE"; readonly to: string };
export type MailStatus = "ACCEPTED" | "NOT_CONFIRMED";
export interface AccountMailer {
  send(message: AccountMail): Promise<MailStatus>;
}
export async function deliverMail(
  mailer: AccountMailer,
  message: AccountMail,
): Promise<MailStatus> {
  try {
    return (await mailer.send(message)) === "ACCEPTED"
      ? "ACCEPTED"
      : "NOT_CONFIRMED";
  } catch {
    return "NOT_CONFIRMED";
  }
}
