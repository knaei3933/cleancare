import { fillPriceSlots } from "./item-prices";
import { compactKey, normalizeText } from "./normalize";
import type { PriceSettings } from "../estimate";

/**
 * 카페 게시글(42 편)의 제품 지식. 문장은 여기 한 곳에 두고, 값은 {{PRICE:...}} 로
 * /admin/prices 의 값(loadPrices → PriceSettings)만 쓴다. 게시글의 옛 값은 넣지 않는다.
 * kakaoReply 는 질문에 나온 제품(최대 3 개)의 문장만 LLM 앞에서 만들어 답한다.
 */
export type CafeProduct = {
  id: string;
  articleId: number;
  label: string;
  aliases: string[];
  spec: string;
  category?: "bed" | "desk";
};

/** 손님에게 한 번에 넣는 제품 수 (답 1,000 자·3090 의 지식 부담을 함께 보기 위함) */
export const PRODUCT_MAX = 3;
const CAFE_BASE = "https://cafe.naver.com/f-e/cafes/29552387/articles";

export const articleUrl = (articleId: number) => `${CAFE_BASE}/${articleId}`;

export const CAFE_PRODUCTS: readonly CafeProduct[] = [
  {
    id: "microwave", articleId: 1593, label: "전자렌지",
    aliases: ["전자렌지", "전자레인지", "전자레인져", "microwave"],
    spec: "구성: 기본 가전렌탈 1~4개 중 하나(비제휴 1년 {{PRICE:term.1y.base.non_affiliate}}). 브랜드 랜덤(파나소닉·미쯔비시·샤프·도시바·아쿠아·하이얼 등), 500~1000W·17~22L, 2018년 이상 랜덤, 세척 완료. 오븐렌지로 바꾸면 추가 요금이 있습니다.",
  },
  {
    id: "refrigerator", articleId: 1592, label: "냉장고",
    aliases: ["냉장고", "냉장", "refrigerator"],
    spec: "1인 80~130L, 2인 140~170L(용량 업 {{PRICE:term.1y.upgradeFridge}}), 패밀리 200~480L은 상담. 기본가전만 고를 때 110L부터, 가전+가구 2개(침대, 책상의자) 신청에는 120~140L을 준비합니다. 기본 요금(비제휴 1년 {{PRICE:term.1y.base.non_affiliate}})에 포함. 브랜드 랜덤, 2018년 이상 랜덤, 분해 세척 완료. 바닥 보호 시트는 별도 추가.",
  },
  {
    id: "washer", articleId: 1591, label: "세탁기",
    aliases: ["세탁기", "washer"],
    spec: "1인 4.2~5.5kg, 2인 6.0~7.0kg(용량 업 {{PRICE:term.1y.upgradeWasher}}), 패밀리 8~10kg은 상담. 기본가전만 고를 때 4.5kg부터, 가전+가구 2개(침대, 책상의자) 신청에는 5.0~6.0kg을 준비합니다. 기본 요금(비제휴 1년 {{PRICE:term.1y.base.non_affiliate}})에 포함. 브랜드·색상은 재고에 따라 랜덤, 2017년 이상, 분해 세척 완료. 드럼식은 상담, 용량 초과 사용은 보증에서 제외됩니다.",
  },
  {
    id: "oil_heater", articleId: 1648, label: "오일히터",
    aliases: ["오일히터", "오일 히터", "oilheater"],
    spec: "모든 메이커 대응, 2021년 이상 랜덤, 세척 완료. 모드는 약 500W·700W·1200W·에코로 전환하고 온도·타이머 설정이 가능합니다. 사용할 때 위·앞뒤 1m 이상, 옆 벽에서 20cm 이상 남깁니다. 1년 {{PRICE:addon.oil_heater}}. 물·인화성 물질·카펫 근처 사용과 전원 코드 눌림에 주의가 필요합니다.",
  },
  {
    id: "heater", articleId: 1642, label: "히터",
    aliases: ["히터", "전기히터", "heater"],
    spec: "400/800W 전환형(약은 상단 히터, 강은 상·하 히터), 모든 메이커 대응, 2023년 이상 랜덤, 세척 완료. 1년 {{PRICE:addon.heater}}. 사용할 때 전방 1m·측면 50cm 이상 확보하고, 물·가연물·카펫 근처 사용에 주의가 필요합니다.",
  },
  {
    id: "aircon", articleId: 1633, label: "에어컨",
    aliases: ["에어컨", "에어콘", "aircon"],
    spec: "6~23조 대응, 샤프·파나소닉·니토리·아이리스오야마·도시바 등, 재고에 따라 연식이 다르고 세척 완료. 본체는 중고 시세 기준 상담. 기본 공사·탈거는 조건에 따라 추가 요금이 있습니다.",
  },
  {
    id: "clothes_dehumidifier", articleId: 1627, label: "의류건조 제습기",
    aliases: ["의류건조기능제습기", "의류건조 제습기", "의류건조제습기"],
    spec: "제습 용량 14조, 1일 최대 6.5L, 물탱크 3.5L, 아이리스오야마·야마젠 등. 1년 {{PRICE:addon.clothes_dehumidifier}}.",
  },
  {
    id: "dehumidifier", articleId: 1609, label: "제습기(6조용)",
    aliases: ["제습기"],
    spec: "6조용, 1일 최대 600ml, 물탱크 2.2L, 약 35dB 저소음, 샤프·아이리스오야마·맥스젠·야마젠 등, 2020년 이상, 세척 완료. 1년 {{PRICE:addon.dehumidifier_6}}.",
  },
  {
    id: "oven_toaster", articleId: 1608, label: "오븐토스터",
    aliases: ["오븐토스터", "오븐 토스터", "토스터"],
    spec: "1000W·8L, 모든 메이커 대응, 2020년 이상 랜덤, 세척 완료. 1년 {{PRICE:addon.toaster}}. 제품 내용을 바꾸면 추가 요금이 있습니다.",
  },
  {
    id: "steam_humidifier", articleId: 1607, label: "스팀가습기",
    aliases: ["스팀가습기", "가습기"],
    spec: "6조용, 아이리스오야마·TEC 등, 2020년 이상 랜덤, 세척 완료, 코드 1.4m. 설치할 때 주변 40~50cm·위 1m 정도 남깁니다. 1년 {{PRICE:addon.steam_humidifier}}.",
  },
  {
    id: "circulator", articleId: 1606, label: "서큘레이터",
    aliases: ["서큘레이터", "circulator"],
    spec: "6조용, 아이리스오야마·TEC 등, 2020년 이상 랜덤, 세척 완료, 코드 1.4m. 1년 {{PRICE:addon.circulator}}.",
  },
  {
    id: "router", articleId: 1605, label: "무선 공유기",
    aliases: ["무선공유기", "공유기", "와이파이공유기", "와이파이"],
    spec: "버팔로·IP타임·틱톡 등, 2020년 이상 랜덤, 세척 완료. 5GHz 1300Mbps + 2.4GHz 450Mbps이고 스마트폰·태블릿·데스크톱·노트북에 사용합니다. 본체·어댑터·RJ48 LAN 케이블 구성. 1년 {{PRICE:addon.router}}. 본체 케이스는 보관이 필요합니다.",
  },
  {
    id: "ceiling_light", articleId: 1604, label: "실링라이트",
    aliases: ["실링라이트", "실링 라이트", "전등", "조명"],
    spec: "2020년 이상, LED 전용, 세척 완료, 리모컨 포함이고 설치·철거도 포함됩니다. 6·8·10·12조용이 있으며 리모컨으로 점등·소등, 상시등, 밝기 조절, 타이머를 씁니다. 관리 화면의 값은 6조용 1년 {{PRICE:addon.light}}이고 다른 조 수는 상담.",
  },
  {
    id: "tv", articleId: 1601, label: "TV",
    aliases: ["tv", "티비", "텔레비전"],
    spec: "기본 32인치, 32인치 초과는 상담. 샤프·파나소닉·EX안테나·하이센스·아이리스오야마 등, 2020년 이상, 세척 완료. 수신 카드·안테나선·리모컨·설치 포함, BS·CS는 유료 방송이라 나오지 않습니다. 일반·튜너리스 1년 {{PRICE:addon.tv32}}, 스마트 TV는 상담.",
  },
  {
    id: "power_strip", articleId: 1599, label: "멀티탭",
    aliases: ["멀티탭", " multitap", "powerstrip"],
    spec: "2022년 이상, 세척 완료, 100V 2~4구. 추가 가전 1개 기준 1년 {{PRICE:addon.power_strip}}. 과부하·문어발 연결·발열을 확인하고 코드 손상에 주의하세요.",
  },
  {
    id: "hair_dryer", articleId: 1598, label: "드라이기",
    aliases: ["드라이기", "드라이어", "헤어드라이기", "헤어드라이어"],
    spec: "100V·1200W, 모든 메이커 대응, 2020년 이상 랜덤, 세척 완료. 1년 {{PRICE:addon.dryer}}. 사용 후 코드를 뽑고 충분히 식힌 뒤 보관합니다.",
  },
  {
    id: "kettle", articleId: 1597, label: "전기포트",
    aliases: ["전기포트", "포트"],
    spec: "100V·0.7~1.2L, 모든 메이커 대응, 2020년 이상 랜덤, 세척 완료. 1년 {{PRICE:addon.kettle}}. 끓이면 자동으로 꺼지고, 유리컵보다 내열 보호가 있는 컵이 좋습니다.",
  },
  {
    id: "fan", articleId: 1596, label: "선풍기",
    aliases: ["선풍기", "fan"],
    spec: "20인치, 모든 메이커 대응, 2022년 이상 랜덤, 세척 완료. 1년 {{PRICE:addon.fan}}. 사용 설명서를 따르고 코드·날개를 안전하게 관리합니다.",
  },
  {
    id: "vacuum", articleId: 1595, label: "청소기",
    aliases: ["청소기", "진공청소기", "vacuum"],
    spec: "기본은 유선 스틱형, 모든 메이커 대응, 2020년 이상 랜덤, 세척 완료. 1년 {{PRICE:addon.vacuum}}. 다른 형태는 상담이 필요합니다.",
  },
  {
    id: "rice_cooker", articleId: 1594, label: "밥솥",
    aliases: ["밥솥", "취사기"],
    spec: "1인은 3합, 2인은 5합이고 그 밖의 용량은 상담이 필요합니다. 기본 가전렌탈에 포함되며 비제휴 1년 {{PRICE:term.1y.base.non_affiliate}}. 모든 메이커 대응, 2018년 이상 랜덤, 세척 완료. 내솥 코팅을 보호해야 합니다.",
  },
  {
    id: "bed_single", articleId: 1589, label: "싱글침대", category: "bed",
    aliases: ["싱글침대", "싱글 침대", "싱글베드", "싱글 베드"],
    spec: "프레임형과 스노코형 중 선택. 공통은 프레임(스노코)+매트리스+커버이고 체중 80kg 제한이며 80kg 초과는 200kg 대응 프레임으로 추가 요금. 프레임형은 95×197×36cm·철제, 스노코형은 100×200×2.5cm·목재. 프레임형 매트리스는 두께 14~20cm, 스노코형 매트리스는 두께 20cm이고 둘 다 스프링(라텍스 제외)입니다. 색상은 블랙·화이트 랜덤. 1년 {{PRICE:addon.bed_single}}, 배송·조립·분해·수거 포함.",
  },
  {
    id: "bed_semidouble", articleId: 1590, label: "세미더블침대", category: "bed",
    aliases: ["세미더블침대", "세미더블 침대", "세미더블베드", "세미 더블침대"],
    spec: "프레임형과 스노코형 중 선택. 공통은 프레임(스노코)+매트리스+커버이고 체중 80kg 제한이며 80kg 초과는 200kg 대응 프레임으로 추가 요금. 프레임형은 120×197×36cm·철제, 스노코형은 120×200×2.5cm·목재. 매트리스는 두께 14~20cm 스프링(라텍스 제외), 색상은 블랙·화이트 랜덤. 1년 {{PRICE:addon.bed_semidouble}}, 배송·조립·분해·수거 포함.",
  },
  {
    id: "desk_120", articleId: 1615, label: "120 책상·의자", category: "desk",
    aliases: ["120책상의자", "120 책상의자", "책상의자120", "책상 의자120", "120책상"],
    spec: "IKEA 120 세트. 책상 120×60cm·높이 73cm·상판 두께 3cm, 상판 강화종이 시트코팅, 다리 철제, 색상 그레이·화이트·오크 랜덤. 의자 폭 약 67cm·높이 90cm(높낮이 조절), 상부 플라스틱·하부 철제·바퀴 플라스틱, 화이트. 1년 {{PRICE:addon.desk_120}}.",
  },
  {
    id: "desk_100", articleId: 1614, label: "100 책상·의자", category: "desk",
    aliases: ["100책상의자", "100 책상의자", "책상의자100", "책상 의자100", "100책상"],
    spec: "IKEA 100 세트. 책상 100×60cm·상판 두께 3cm, 상판 강화종이 시트코팅, 다리 철제, 색상 그레이·화이트·오크 랜덤. 기사 안에서 책상 높이는 73cm와 74cm 두 표기가 있어 실제 설치 전에 확인이 필요합니다. 의자 폭 약 67cm·높이 90cm(높낮이 조절), 상부 플라스틱·하부 철제·바퀴 플라스틱, 화이트. 1년 {{PRICE:addon.desk_100}}.",
  },
  {
    id: "cool_mat", articleId: 1793, label: "쿨매트",
    aliases: ["쿨매트", "coolmat"],
    spec: "싱글 100×200cm, 세미더블 120×200cm. 체온 흡수로 여름밤 수면을 돕습니다. 금액·대상은 담당자가 확인합니다.",
  },
  {
    id: "electric_blanket", articleId: 1649, label: "전기담요",
    aliases: ["전기담요", "전기담"],
    spec: "싱글 80×160cm(6단·9시간 타이머), 세미더블 133×188cm(6단·6시간 타이머), 약 45±5℃까지, 세탁 가능. 싱글 1년 {{PRICE:addon.eblanket_single}}, 세미더블 1년 {{PRICE:addon.eblanket_semidouble}}.",
  },
  {
    id: "topper", articleId: 1634, label: "토퍼",
    aliases: ["토퍼", "매트리스토퍼", "매트리스 토퍼"],
    spec: "니토리·코난 랜덤, 메모리폼, 그레이, 100×200cm, 두께 10cm, 2019년 이상, 세척 완료. 매트리스 위에 그대로 사용합니다. 금액은 담당자가 확인합니다.",
  },
  {
    id: "indoor_drying_rack", articleId: 1628, label: "실내 의류건조대",
    aliases: ["실내의류건조대", "실내 의류건조대", "의류건조대", "세탁건조대"],
    spec: "코난, 철제(스틸), 펼친 크기 70×67×130cm, 2020년 이상, 세척 완료. 금액은 담당자가 확인합니다.",
  },
  {
    id: "curtain", articleId: 1622, label: "커튼",
    aliases: ["커튼", "커덴", "curtain"],
    spec: "178cm(200×178)·195cm(200×195) 두 종을 함께 가져가 설치 장소에 맞게 달아 줍니다. 천 재질, 두께 2.5mm, 속커튼 포함, 그레이·화이트·베이지 등 랜덤, 세척 완료. 암막 커튼은 취급하지 않습니다. 1년 {{PRICE:addon.curtain}}.",
  },
  {
    id: "hanger_rack", articleId: 1621, label: "행거",
    aliases: ["행거", "옷걸이", "옷 걸이", "옷걸이행거"],
    spec: "IKEA 철제 화이트, 99×46×152cm, 2020년 이상, 세척 완료. 옷 걸이용이며 최대 20kg까지만 버티고 가방 같은 무거운 물건은 권장하지 않습니다. 벽지에 긁히지 않게 주의하세요. 1년 {{PRICE:addon.hanger_rack}}.",
  },
  {
    id: "shelf_3", articleId: 1620, label: "3단 수납장",
    aliases: ["3단수납장", "수납장", "3단 수납장"],
    spec: "목재, 화이트·오크·브라운 랜덤, 41.9×29.8×87.8cm, 2020년 이상, 세척 완료. 1년 {{PRICE:addon.shelf_3}}.",
  },
  {
    id: "tv_stand", articleId: 1619, label: "티비다이",
    aliases: ["티비다이", "티비 다이", "tv다이", "tv 다이"],
    spec: "IKEA 철제 화이트, 90×35.5×40cm, 2020년 이상, 세척 완료. 1년 {{PRICE:addon.tv_stand}}.",
  },
  {
    id: "underbed_storage", articleId: 1617, label: "침대·서랍장",
    aliases: ["침대서랍장", "침대 서랍장", "서랍장", "침대밑수납함", "침대 밑수납함"],
    spec: "니토리·코난 랜덤, 플라스틱, 브라운, 32.5×72.5×60cm·두께 13.8cm, 2020년 이상, 세척 완료. 1개 1년 {{PRICE:addon.underbed_storage}}이고 여러 개는 신청 수량 조건에 따릅니다.",
  },
  {
    id: "floor_desk_chair", articleId: 1616, label: "좌식책상·의자",
    aliases: ["좌식책상의자", "좌식 책상의자", "좌식책상", "좌식의자"],
    spec: "니토리·코난 랜덤 세트. 좌식책상 80×60×36cm, 상판 합성목재 시트코팅, 다리 철제, 그레이·화이트·블랙 랜덤. 의자 40×50.5×39.5cm, 목재 오크. 벽지·바닥 손상 주의가 필요합니다. 1년 {{PRICE:addon.floor_desk_chair}}.",
  },
  {
    id: "recommended_rentals", articleId: 1665, label: "추천 렌탈상품",
    aliases: ["추천렌탈상품", "추천 렌탈상품", "코타츠", "전기카펫", "세탁봉"],
    spec: "코타츠는 본체·좌식의자·이불(바닥이불 제외), 75×75×38cm, 이불 190×190cm, 여름에는 이불 분리. 전기카펫은 3조 235×195cm+러그 250×200cm. 세탁봉은 스테인리스 2~3m 조절, 2~4개 설치 가능. 실내 건조대는 접이식. 금액은 담당자가 확인합니다.",
  },
  {
    id: "appliance_rental", articleId: 1364, label: "파이팅 가전렌탈",
    aliases: ["파이팅가전렌탈", "가전렌탈"],
    spec: "기본 가전 1~4개와 희망 가전 1~4개를 합해 최대 8개까지 기본 요금이고 배송·설치·회수가 포함됩니다. 비제휴 1년 {{PRICE:term.1y.base.non_affiliate}}, 제휴 {{PRICE:term.1y.base.affiliate}}, 제휴+후기 {{PRICE:term.1y.base.affiliate_review}}. 용량 업과 추가 가전은 각각 안내 기준이 있습니다.",
  },
  {
    id: "furniture_rental", articleId: 1311, label: "파이팅 가구렌탈",
    aliases: ["파이팅가구렌탈", "가구렌탈"],
    spec: "침대·책상의자·수납·행거·커튼 등 가구는 가전렌탈과 함께 신청할 때만 선택합니다. 침대는 입주 당일 가능성이 높고 나머지는 다음 날이 될 수 있습니다. 세부 금액은 각 품목의 관리 화면 값과 상담으로 확인합니다.",
  },
  {
    id: "seasonal_appliances", articleId: 1310, label: "계절 가전",
    aliases: ["계절가전", "계절 가전", "여름가전", "겨울가전"],
    spec: "여름은 제습기(5.6L·14조·탱크 2L)·건조대·스탠드 선풍기로, 겨울은 3조 전기카펫+러그·전기담요·9조 가열식 스팀가습기로 구성합니다. 서큘레이터는 공통입니다. 수령일부터 약 12개월 사용하며 금액·재고는 상담으로 확인합니다.",
  },
  {
    id: "rental_guide", articleId: 1312, label: "렌탈 안내",
    aliases: ["렌탈안내", "렌탈 안내"],
    spec: "가전·가구 렌탈과 추천 상품, 바닥 보호 카펫, 자전거 렌탈을 하나의 안내로 정리한 글입니다. 신청·견적·상담은 이 앱의 안내를 따릅니다.",
  },
  {
    id: "floor_sheet", articleId: 1496, label: "바닥카펫",
    aliases: ["바닥카펫", "바닥 카펫", "바닥보호카펫", "타일카펫", "카펫"],
    spec: "고무+카펫 500×500mm 타일로 보온·방음·바닥 보호에 사용하고 설치 후 회수하므로 처분비가 없습니다. 관리 화면의 값은 6조 1년 {{PRICE:floorSheet}}이고 다른 조 수는 방 확인 후 안내합니다.",
  },
  {
    id: "bicycle", articleId: 1347, label: "자전거",
    aliases: ["자전거", "bicycle"],
    spec: "20·26·27인치. 20인치 1년 {{PRICE:bicycle}}이고 26·27인치는 관리 화면 값 확인이 필요합니다. 바구니·기어·열쇠·라이트 등 구성은 모델별로 다르고 방범등록은 클린케어 쪽에서 되어 있습니다.",
  },
  {
    id: "review_discount", articleId: 1752, label: "후기 할인",
    aliases: ["후기할인", "후기 할인", "리뷰할인"],
    spec: "제휴 부동산 이용 후기를 메인으로 입주 후 1개월 안에 작성하는 이벤트입니다. 적용 여부와 금액은 견적 기준으로 확인하며 현재 비제휴 {{PRICE:term.1y.base.non_affiliate}}, 제휴 {{PRICE:term.1y.base.affiliate}}, 제휴+후기 {{PRICE:term.1y.base.affiliate_review}}입니다.",
  },
];

const PRICE_INFO_RE = /(얼마|가격|요금|비용|금액|렌탈비|렌탈료|견적)/i;
/**
 * 역방향: 제품 이름이 있으면 기본으로 products 고정답. 아래는 products 앞에서/기존 길이 맡는 물음만 뺀다.
 * 값, 기간(1년·2년·개월), 연장, 수량, 계단, 제휴 부동산, 추천상품(코타츠 등), 자전거 구매, 배송·수거 일정.
 */
/** 값과 함께 물었을 때만: 이미 사양을 분명히 물은 물음은 products 고정답을 유지한다 ("싱글침대 사이즈랑 가격"). */
const PRICE_WITH_SPEC_RE = /(사이즈|크기|길이|(?<![가-힣])가로|세로|높이|폭|무게|두께|재질|색상|색깔|색은|스노코|목재|철제|스틸|매트리스|매트)/i;
const PRESERVE_ROUTE_RE =
  /(^|[^0-9])(1|2)년([^0-9]|$)|일년|한해|6개월|1개월|12개월|기간|연장|(\d+|한|두|세|네)(개|대)|하나더|두개|몇개|몇대|몇장|장수|만빌리|용량업|큰거|더큰|크게|업그레이드|추가|도난|분실|사고|보험|펑크|타이어|브레이크|(은|는|이|가)요$|계단|제휴|부동산|코타츠|전기카펫|세탁봉|사고싶|구매|배송일|배송언제|언제배송|수거언제|회수언제|언제|일정|날짜/i;
const CATEGORY_HINTS: Record<NonNullable<CafeProduct["category"]>, RegExp> = {
  bed: /(침대|베드)/,
  desk: /(책상|탁자)/,
};

export function matchProducts(text: string, products: readonly CafeProduct[] = CAFE_PRODUCTS): CafeProduct[] {
  const q = compactKey(text);
  const direct = products.filter((p) => p.aliases.some((a) => q.includes(compactKey(a))));
  // 이미 찾은 제품과 같은 무리는 다시 늘리지 않는다("싱글침대"에 세미더블을 붙이지 않는다).
  // "책상이랑 의자 + 전자렌지" 처럼 사이즈 없는 무리와 다른 제품이 섞이면 무리 전체(100·120)를 함께 넣는다.
  const matched = [...direct];
  const generic = Object.entries(CATEGORY_HINTS)
    .filter(([, re]) => re.test(q))
    .map(([category]) => category);
  for (const category of generic) {
    if (category === "desk" && !/(의자|체어)/.test(q)) continue;
    if (matched.some((p) => p.category === category)) continue;
    matched.push(...products.filter((p) => p.category === category));
  }
  // "오일히터" 안의 "히터", "의류건조제습기" 안의 "제습기" 처럼 더 긴 이름에 흡수되는 짧은 이름은 뺀다.
  const filtered = matched.filter((p) => !matched.some((o) => o.id !== p.id && o.aliases.some((a) => compactKey(a).includes(compactKey(p.aliases[0])))));
  return filtered.slice(0, PRODUCT_MAX);
}

export function productReply(text: string, prices: PriceSettings): string | null {
  const matched = matchProducts(text);
  if (!matched.length || !isProductDetailAsk(text)) return null;
  const lines = matched.map((p) => `${p.label}: ${fillPriceSlots(p.spec, prices).replace(/\s+/g, " ").trim()} 상세: ${articleUrl(p.articleId)}`);
  const answer = lines.join("\n");
  return answer.length > 1000 ? null : answer;
}

function isProductDetailAsk(text: string): boolean {
  // 역방향: 제품이 맞으면 사양 낱말이 없어도 products 고정답. 값·기간·수량과 기존 특별 길만 뺀다.
  // 단, "싱글침대 사이즈랑 가격" 처럼 값을 물어도 사양이 함께 있으면 URL 있는 고정답을 유지한다.
  const price = PRICE_INFO_RE.test(normalizeText(text));
  if (PRESERVE_ROUTE_RE.test(compactKey(text))) return false;
  return !price || PRICE_WITH_SPEC_RE.test(normalizeText(text));
}
