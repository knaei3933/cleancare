import Link from "next/link";
import { ctx, customerOrigin, requireAdminOrRedirect } from "@/src/lib/server";
import { listAgencies } from "@/src/lib/agencies";
import { baseTierOf } from "@/src/lib/partner-agencies";
import { loadPrices, termPrices, yen } from "@/src/lib/estimate";
import { AdminShell } from "../AdminShell";
import { NoticePanel } from "../[id]/NoticePanel";
import { RentalEndControls } from "./RentalEndControls";
import { oneYearExtensionPrice, rentalEndNeedsAttention, rentalEndNotice, RENTAL_END_LABELS, type RentalEndChoiceKind } from "@/src/lib/rental-end";
import { linkKeyFromEnv, signViewToken } from "@/src/lib/kakao-link";
import { todayIn } from "@/src/lib/dates";

export const dynamic = "force-dynamic";

function expiry(now: Date): Date {
  const day = 24 * 3600_000;
  return new Date(Math.floor(now.getTime() / day) * day + 8 * day);
}

const fmt = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

export default async function RentalEndList() {
  await requireAdminOrRedirect();
  const { svc, db } = await ctx();
  const [all, agencies, prices] = await Promise.all([svc.list(), listAgencies(db), loadPrices(db)]);
  const o = todayIn("Asia/Tokyo", new Date());
  const linkKey = linkKeyFromEnv(process.env).key;
  const origin = customerOrigin();
  const partners = agencies.filter((a) => a.partner).map((a) => a.name);
  const now = new Date();
  const items = all
    .map((a) => {
      const win = rentalEndNeedsAttention(a, o);
      if (!win) return null;
      const viewUrl =
        linkKey && origin && a.refNo
          ? `${origin}/my#v=${signViewToken(linkKey, a.refNo, a.accessEpoch, expiry(now))}`
          : origin
            ? `${origin}/my`
            : "/my";
      const tier = baseTierOf(a.data, partners);
      const extension = oneYearExtensionPrice(termPrices(prices, "1y").base[tier]);
      const notice = rentalEndNotice(a, viewUrl, extension);
      return { a, win, notice, extension, viewUrl };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((x, y) => (x.win.dueDays ?? 999) - (y.win.dueDays ?? 999));

  return (
    <AdminShell current="rental-end">
      <h1>끝이 가까운 렌탈</h1>
      <p className="muted">
        회수 예정일의 45일 전부터 30일 전까지 보입니다. 고객이 보낸 선택이 열려 있으면 이 구간을 지나도 계속 보입니다. 카톡 문구를 복사한 뒤
        아래에서 “보냄”을 눌러 주세요.
      </p>
      {items.length === 0 ? (
        <p className="muted">지금은 안내할 신청이 없습니다.</p>
      ) : (
        <div className="end-list">
          {items.map(({ a, win, notice, extension }) => {
            const chosen = a.endChoice;
            return (
              <section key={a.id} className="sheet end-item" aria-labelledby={`end-${a.id}`}>
                <h2 id={`end-${a.id}`}>
                  <Link href={`/admin/${a.id}`}>{a.refNo}</Link> {a.data.name}
                </h2>
                <dl className="end-summary">
                  <dt>회수 예정</dt>
                  <dd>
                    {a.pickup?.date ?? "-"}
                    {a.pickup?.manual ? "" : " 무렵"}
                    {win.dueDays !== null && <span className="sub">{win.dueDays}일 남음</span>}
                  </dd>
                  <dt>상태</dt>
                  <dd>{a.status === "completed" ? "거래 완료" : "납품 완료"}</dd>
                  <dt>전화</dt>
                  <dd>{a.data.phone || "-"}</dd>
                  <dt>카카오톡 ID</dt>
                  <dd>{a.data.kakaoId || "-"}</dd>
                  <dt>고객 선택</dt>
                  <dd>
                    {chosen ? `${RENTAL_END_LABELS[chosen.choice as RentalEndChoiceKind]} · ${chosen.status === "requested" ? "확인 대기" : chosen.status === "approved" ? "확정" : "다시 선택"}` : "아직 없음"}
                    {chosen?.status === "requested" && <span className="sub">{fmt(chosen.requestedAt)}</span>}
                  </dd>
                  <dt>연장 기준</dt>
                  <dd>{extension === null ? "요금 확인 후" : `${yen(extension)} (세금 별도)`}</dd>
                  {chosen?.move && (
                    <>
                      <dt>옮기기 전</dt>
                      <dd lang="ja">
                        {chosen.move.fromAddress} {chosen.move.fromBuilding} {chosen.move.fromRoom}
                      </dd>
                      <dt>옮길 곳</dt>
                      <dd lang="ja">
                        {chosen.move.toAddress} {chosen.move.toBuilding} {chosen.move.toRoom}
                      </dd>
                    </>
                  )}
                </dl>
                <NoticePanel notices={[{ kind: `end-${a.id}`, title: `렌탈 종료 안내 · ${a.refNo}`, text: notice }]} />
                <RentalEndControls
                  id={a.id}
                  version={a.version}
                  choice={(chosen?.choice ?? "pickup") as RentalEndChoiceKind}
                  status={chosen?.status ?? "requested"}
                  hasChoice={!!chosen}
                  requestedAt={chosen ? fmt(chosen.requestedAt) : "-"}
                  decidedAt={chosen?.decidedAt ? fmt(chosen.decidedAt) : null}
                  decisionNote={chosen?.decisionNote ?? ""}
                  contactedAt={a.endContactedAt ? fmt(a.endContactedAt) : null}
                />
              </section>
            );
          })}
        </div>
      )}
    </AdminShell>
  );
}
