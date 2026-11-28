import { describe, expect, it } from "vitest";
import { clientKey, parseHops, pickClientIp, sourceKey } from "../src/lib/client-ip.mjs";

describe("보낸 곳 판별 (L-r2-1): 믿는 프록시 단수", () => {
  it("단수 0 (기본): X-Forwarded-For 는 무시하고 소켓 주소", () => {
    expect(pickClientIp("10.9.0.1", "192.0.2.7", 0)).toBe("192.0.2.7");
    expect(pickClientIp("10.9.0.1, 10.9.0.2", "192.0.2.7", 0)).toBe("192.0.2.7");
    expect(pickClientIp(undefined, "192.0.2.7", 0)).toBe("192.0.2.7");
  });

  it("단수 1: 소켓은 프록시, 그 프록시가 붙인 마지막 항목이 손님", () => {
    // 손님이 꾸민 값(6.6.6.6)이 앞에 있어도, 프록시가 덧붙인 마지막 항목을 쓴다
    expect(pickClientIp("6.6.6.6, 198.51.100.20", "10.0.0.1", 1)).toBe("198.51.100.20");
    expect(pickClientIp("198.51.100.20", "10.0.0.1", 1)).toBe("198.51.100.20");
  });

  it("NAS (손님 → Cloudflare → cloudflared → 앱) 은 단수 1: Cloudflare 가 끝에 붙인 손님 주소", () => {
    // 손님이 XFF 를 꾸며 보내도 Cloudflare 는 그 뒤에 실제 주소를 붙인다. 소켓은 cloudflared 컨테이너.
    expect(pickClientIp("6.6.6.6, 7.7.7.7, 198.51.100.20", "172.30.0.5", 1)).toBe("198.51.100.20");
    expect(pickClientIp("198.51.100.20", "172.30.0.5", 1)).toBe("198.51.100.20");
    // 단수를 2 로 크게 잡으면 꾸민 값이 뽑힌다 (그래서 1)
    expect(pickClientIp("7.7.7.7, 198.51.100.20", "172.30.0.5", 2)).toBe("7.7.7.7");
  });

  it("단수 2 (CDN → nginx → 앱): 오른쪽에서 두 번째", () => {
    expect(pickClientIp("6.6.6.6, 198.51.100.20, 203.0.113.9", "10.0.0.1", 2)).toBe("198.51.100.20");
  });

  it("헤더가 단수보다 짧으면 가장 왼쪽(가장 먼 곳)을 쓰고, 소켓 주소로 무너지지 않는다", () => {
    expect(pickClientIp("198.51.100.20", "10.0.0.1", 3)).toBe("198.51.100.20");
    expect(pickClientIp(undefined, "10.0.0.1", 2)).toBe("10.0.0.1");
  });

  it("헤더가 여러 줄(배열)이어도 하나로 이어서 본다, 빈 항목·공백은 무시", () => {
    expect(pickClientIp(["6.6.6.6", " 198.51.100.20 ,"], "10.0.0.1", 1)).toBe("198.51.100.20");
  });

  it("이상한 값은 잘라서 길이 100 이하, 소켓 주소가 없으면 'unknown'", () => {
    expect(pickClientIp("x".repeat(500), "10.0.0.1", 1).length).toBeLessThanOrEqual(100);
    expect(pickClientIp(undefined, undefined, 0)).toBe("unknown");
  });

  it("TRUSTED_PROXY_HOPS 읽기: 비었거나 이상하면 0, 0~5 만 허용", () => {
    expect(parseHops(undefined)).toBe(0);
    expect(parseHops("")).toBe(0);
    expect(parseHops("1")).toBe(1);
    expect(parseHops("2")).toBe(2);
    expect(() => parseHops("-1")).toThrow();
    expect(() => parseHops("abc")).toThrow();
    expect(() => parseHops("9")).toThrow();
  });
});

describe("세는 단위 (REVIEW-nas M3): IPv6 는 /64 로 묶는다", () => {
  it("IPv6 는 앞 64비트(/64) 하나로 센다: 같은 /64 의 다른 주소는 같은 값", () => {
    expect(sourceKey("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(sourceKey("2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2::/64");
    expect(sourceKey("2001:0DB8:0001:0002:0:0:0:5")).toBe("2001:db8:1:2::/64");
    expect(sourceKey("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    expect(sourceKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(sourceKey("::1")).toBe("0:0:0:0::/64");
    expect(sourceKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(sourceKey("[2001:db8:1:2::9]")).toBe("2001:db8:1:2::/64");
  });
  it("IPv4·IPv4 매핑 IPv6 는 주소 그대로 (IPv4 1개 = 1곳)", () => {
    expect(sourceKey("198.51.100.20")).toBe("198.51.100.20");
    expect(sourceKey("::ffff:198.51.100.20")).toBe("198.51.100.20");
    expect(sourceKey("::ffff:c633:6414")).toBe("198.51.100.20");
  });
  it("주소가 아닌 값은 그대로 (길이 100 이하)", () => {
    expect(sourceKey("unknown")).toBe("unknown");
    expect(sourceKey("not:an:ip:zz::1")).toBe("not:an:ip:zz::1");
    expect(sourceKey("x".repeat(500)).length).toBeLessThanOrEqual(100);
  });
  it("clientKey = 단수로 고른 손님 주소를 세는 단위로 (server.mjs 가 쓰는 것)", () => {
    expect(clientKey("6.6.6.6, 2001:db8:1:2::77", "172.30.0.5", 1)).toBe("2001:db8:1:2::/64");
    expect(clientKey("2001:db8:9:9::1, 198.51.100.20", "172.30.0.5", 1)).toBe("198.51.100.20");
    expect(clientKey(undefined, "::ffff:10.0.0.1", 0)).toBe("10.0.0.1");
  });
});
