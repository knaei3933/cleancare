import { redirect } from "next/navigation";

/** 렌탈 신청은 /apply 하나로 받는다. 예전·다른 안내에서 /rental 로 와도 같은 신청서로 보낸다 */
export default function RentalRedirect() {
  redirect("/apply");
}
