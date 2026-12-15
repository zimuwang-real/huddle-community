import { Logo } from "@/components/Icon";
import { requireHuman } from "@/lib/human";
import { joinProjectAction, switchAccountAction } from "./actions";
import { JoinForm } from "./JoinForm";

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ switchFailed?: string }>;
};

export default async function JoinPage({ params, searchParams }: Props) {
  const { token } = await params;
  const human = await requireHuman(`/join/${encodeURIComponent(token)}`);
  const { switchFailed } = await searchParams;
  return (
    <div className="auth">
      <div className="auth-card">
        <Logo size={40} />
        <JoinForm
          email={human.email || human.name}
          joinAction={joinProjectAction.bind(null, token, human.actor.userId)}
          switchAction={switchAccountAction.bind(null, token)}
          switchFailed={switchFailed === "1"}
        />
      </div>
    </div>
  );
}
