import { LoginForm } from "@/features/auth/login-form";

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  // Данные входа можно передать в ссылке (например, из QR-кода): форма подставит их и сразу войдёт.
  return <LoginForm initialEmail={single(params.email)} initialPassword={single(params.password)} />;
}
