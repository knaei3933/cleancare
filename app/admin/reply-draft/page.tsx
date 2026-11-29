import { requireAdminOrRedirect } from "@/src/lib/server";
import { AdminShell } from "../AdminShell";
import { ReplyDraftClient } from "./ReplyDraftClient";

export const dynamic = "force-dynamic";

export default async function ReplyDraftPage() {
  await requireAdminOrRedirect();
  return (
    <AdminShell current="reply">
      <h1>AI 답변 초안</h1>
      <p className="muted">
        카카오톡에 온 손님 메시지를 붙여 넣으면, 대표님 PC 의 AI 가 FAQ 를 보고 답변 초안을 만듭니다. 손님 글과 초안은 저장하지 않습니다. 보내기 전에 꼭 읽고 고쳐
        주세요.
      </p>
      <ReplyDraftClient />
    </AdminShell>
  );
}
