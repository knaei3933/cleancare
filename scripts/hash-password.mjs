// 대표 비밀번호의 해시를 만든다. 비밀번호는 화면에 표시하지 않고, 해시만 출력한다.
// 사용: npm run hash-password   → 출력된 한 줄을 ADMIN_PASSWORD_HASH 로 설정
import { stdin, stdout } from "node:process";
import { hashPassword } from "../src/lib/password.mjs";

function ask(prompt) {
  return new Promise((resolve) => {
    stdout.write(prompt);
    let buf = "";
    const tty = stdin.isTTY;
    if (tty) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (ch) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n" || c === "\u0004") {
          if (tty) stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          resolve(buf);
          return;
        }
        if (c === "\u0003") process.exit(130);
        if (c === "\u007f") buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    stdin.on("data", onData);
  });
}

const pw = await ask("새 비밀번호 (12자 이상): ");
if (pw.length < 12) {
  console.error("12자 이상으로 정해 주세요.");
  process.exit(1);
}
const again = await ask("한 번 더: ");
if (pw !== again) {
  console.error("두 번 입력한 값이 다릅니다.");
  process.exit(1);
}
console.log(hashPassword(pw));
