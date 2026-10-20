"use client";

import { KeyRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { CopyField } from "@/components/copy-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface Credentials {
  email: string;
  displayName: string;
  temporaryPassword: string;
  /** Новый человек или сброс пароля — меняет только заголовок. */
  kind: "created" | "reset";
}

/** Временный пароль виден один раз: показываем почту и пароль крупно, с копированием, и объясняем, что дальше. */
export function CredentialsDialog({
  credentials,
  onClose,
}: {
  credentials: Credentials | null;
  onClose: () => void;
}) {
  const t = useTranslations("workspace.credentials");
  return (
    <Dialog open={credentials !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {credentials ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <KeyRound aria-hidden="true" className="size-5" />
                {t(credentials.kind === "created" ? "titleCreated" : "titleReset", {
                  name: credentials.displayName,
                })}
              </DialogTitle>
              <DialogDescription>{t("description")}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3" data-testid="credentials">
              <CopyField label={t("email")} value={credentials.email} />
              <CopyField label={t("password")} value={credentials.temporaryPassword} />
              <Alert>
                <AlertDescription>{t("once")}</AlertDescription>
              </Alert>
            </div>
            <DialogFooter>
              <Button onClick={onClose}>{t("done")}</Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
