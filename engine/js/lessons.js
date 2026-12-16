// Lessons describe this app's calculations, not a promise about the market.

export const LESSONS = [
  {
    id: "advice",
    title: { sq: "Çfarë është ky aplikacion", en: "What this app is" },
    body: {
      sq: [
        "FL Engine vizaton çmimin dhe llogarit strukturë, zona dhe sinjale. Nuk është këshillë financiare dhe nuk di të ardhmen.",
        "Çdo numër në testin historik del nga qirinjtë e ngarkuar. Nuk ka rezultat të shkruar me dorë. Nëse filtri nuk ndryshon tabelën, ai nuk ndryshoi sinjalet në këtë mostër.",
        "Një fitore e lartë në përqindje mund të shoqërohet me mesatare R afër zeros, sepse objektivi i parë shpesh është më i vogël se stopi.",
      ],
      en: [
        "FL Engine draws price and calculates structure, zones, and signals. It is not financial advice and it does not know the future.",
        "Every backtest number comes from the candles that were loaded. Nothing is typed in by hand. If a filter does not change the table, it did not change the signals on this sample.",
        "A high win rate can still sit next to an average R near zero, because the first target is often smaller than the stop.",
      ],
    },
  },
  {
    id: "data",
    title: { sq: "Nga vijnë çmimet", en: "Where prices come from" },
    body: {
      sq: [
        "BTC, ETH, ari dhe euro lexohen live nga Binance, pa çelës. Ari është PAXGUSDT: një token që mban ar të alokuar, afër një ounce, jo domosdoshmërisht çmimi i brokerit tënd. Euro është EURUSDT.",
        "USDJPY, USDCHF, EURCHF, GBPUSD, argjendi, US100 dhe US30 vijnë nga Yahoo përmes një pune që ruan skedarët JSON afërsisht çdo 30 minuta. Argjendi dhe indekset janë futures, jo çmimi cash.",
        "Ora te çmimi është ora e qiriut të fundit ose e çmimit të fundit. Kalibroje me bid-in e Vantage nëse do që të përputhet me MT5.",
      ],
      en: [
        "BTC, ETH, gold, and euro are read live from Binance, with no key. Gold is PAXGUSDT: a token backed by allocated gold, near one ounce, not necessarily your broker's price. Euro is EURUSDT.",
        "USDJPY, USDCHF, EURCHF, GBPUSD, silver, US100, and US30 come from Yahoo through a job that stores JSON about every 30 minutes. Silver and the indices are futures, not the cash price.",
        "The clock by the price is the last candle or the latest price. Calibrate with the Vantage bid if you want it to match MT5.",
      ],
    },
  },
  {
    id: "structure",
    title: { sq: "BOS, CHoCH, CHoCH+", en: "BOS, CHoCH, CHoCH+" },
    body: {
      sq: [
        "Një swing është një pivot: maja më e lartë, ose fundi më i ulët, se 3 qirinj majtas dhe 3 djathtas. Përdoret vetëm pasi të jenë mbyllur 3 qirinjtë djathtas. Prandaj shigjeta nuk vendoset në majë, por kur struktura është e konfirmuar.",
        "BOS (thyerje strukture) është mbyllje përtej swing-ut të fundit në drejtimin e prirjes. CHoCH (ndryshim karakteri) është e njëjta thyerje kundër prirjes. CHoCH+ është CHoCH ku trupi i qiriut është të paktën sa ATR(14).",
        "Shigjeta vendoset në qiriun ku edhe Smart Trail është në të njëjtin drejtim, jo më vonë se 3 qirinj pas thyerjes. Nuk zhvendoset mbrapsht.",
      ],
      en: [
        "A swing is a pivot: a high, or a low, beyond the 3 candles on each side. It is used only after those 3 right-hand candles have closed. The arrow is not placed on the extreme. It is placed when the structure is confirmed.",
        "BOS is a close through the latest swing in the direction of the trend. CHoCH is the same break against the trend. CHoCH+ is a CHoCH whose candle body is at least the ATR(14).",
        "The arrow is placed on the candle where the Smart Trail also agrees, at most 3 candles after the break. It is not moved back onto an older candle.",
      ],
    },
  },
  {
    id: "obfvg",
    title: { sq: "Order block dhe FVG", en: "Order blocks and FVGs" },
    body: {
      sq: [
        "Order block-u këtu është qiriu i fundit i kundërt para thyerjes së strukturës. Një bllok blerjeje është qiri rënës para një BOS/CHoCH blerëse. Konsiderohet i konsumuar kur një qiri mbyllet përtej anës së tij të largët.",
        "FVG është hendeku mes qiriut të parë dhe të tretit të një tresheje. Blerje: fundi i të tretit mbi majën e të parit. Mbushet kur çmimi e kalon të gjithë hendekun, jo vetëm gjysmën.",
        "Grafiku mban vetëm zonat e fundit të pambyllura, që të mos mbulohet çmimi.",
      ],
      en: [
        "An order block here is the last opposite candle before a structure break. A bullish block is a down candle before a bullish BOS or CHoCH. It is mitigated when a candle closes through its far side.",
        "A fair value gap is the space between candle one and candle three. Bullish: the third low is above the first high. It is filled when price trades through the whole gap, not just the midpoint.",
        "The chart keeps only the latest unfilled zones, so price stays readable.",
      ],
    },
  },
  {
    id: "zones",
    title: { sq: "Premium, ekuilibër, discount", en: "Premium, equilibrium, discount" },
    body: {
      sq: [
        "Vargu merret nga swing-u i fundit i konfirmuar lart dhe ai poshtë. Ekuilibri është mesi. Mbi mes është premium (e shtrenjtë për blerje), nën mes është discount.",
        "Kjo është një vizatim i këmbës aktuale, jo një parashikim. Kur formohet një swing i ri i konfirmuar, vargu ndryshon dhe qëndron aty.",
      ],
      en: [
        "The range is the latest confirmed swing high and swing low. Equilibrium is the midpoint. Above it is premium, below it is discount.",
        "This draws the current leg. It is not a forecast. When a new swing is confirmed, the range changes and then stays.",
      ],
    },
  },
  {
    id: "levels",
    title: { sq: "Nivelet e periudhës së kaluar", en: "Previous-period levels" },
    body: {
      sq: [
        "Dita e tregut fillon në 17:00 sipas New York-ut. PDH dhe PDL janë maja dhe fundi i ditës së plotë para kësaj. Java e kaluar, muaji i kaluar dhe e hëna merren po ashtu vetëm pasi të jenë mbyllur.",
        "E hëna e javës së tanishme shfaqet pasi dita e saj ka mbaruar. Deri atëherë shfaqet e hëna e javës së kaluar.",
        "4H e kaluar është kova e fundit e plotë 00, 04, 08, 12, 16 ose 20 UTC. Nuk nxirret dot nga qirinj ditorë.",
      ],
      en: [
        "The trading day starts at 17:00 New York. PDH and PDL are the high and low of the completed day before this one. Previous week, previous month, and Monday are taken the same way, only after they have closed.",
        "This week's Monday is shown after that day has finished. Until then you see last week's Monday.",
        "The previous 4H is the last finished bucket at 00, 04, 08, 12, 16, or 20 UTC. It cannot be read from daily candles.",
      ],
    },
  },
  {
    id: "trail",
    title: { sq: "Smart Trail", en: "Smart Trail" },
    body: {
      sq: [
        "Trail-i është një ndalesë që ndjek çmimin me ATR(10) × 2.4, e llogaritur në mbyllje. Në blerje qëndron nën çmim dhe vetëm ngrihet. Në shitje qëndron mbi çmim dhe vetëm ulet. Kthehet kur mbyllja e kalon.",
        "Reja blu është poshtë trail-it kur prirja është blerje. Reja e kuqe është sipër kur është shitje. Trashësia është 0.85×ATR.",
        "Qiriu që ende s’është mbyllur mund ta lëvizë reën. Sinjalet nuk dalin nga ai qiri.",
      ],
      en: [
        "The trail is a stop that follows price by ATR(10) × 2.4, calculated on the close. In an uptrend it sits under price and only rises. In a downtrend it sits above price and only falls. It flips when the close crosses it.",
        "The blue cloud is under the trail in an uptrend. The red cloud is above it in a downtrend. The thickness is 0.85×ATR.",
        "The candle that is still open can move the cloud. Signals are not taken from that candle.",
      ],
    },
  },
  {
    id: "sweep",
    title: { sq: "Sweep dhe seancat", en: "Sweeps and sessions" },
    body: {
      sq: [
        "Sweep i blerjes: fitili zbret nën një swing të poshtëm të 48 qirinjve të fundit dhe qiriu mbyllet mbi atë swing. Sweep i shitjes është e kundërta. Shenja është një × te fitili.",
        "Seancat, në UTC: Azia 00:00–08:00, Londra 07:00–16:00, New York 12:00–21:00. Kutia është maja dhe fundi i qirinjve brenda asaj oreje, për atë ditë. Londra dhe New York mbivendosen dhe kjo është me qëllim.",
        "Kutitë shfaqen në 1h dhe poshtë. Në 4h dhe 1D qiriu është më i gjerë se seanca.",
      ],
      en: [
        "A buy sweep: the wick trades under a swing low from the last 48 candles and the candle closes back above it. A sell sweep is the reverse. The mark is an × at the wick.",
        "Sessions, in UTC: Asia 00:00–08:00, London 07:00–16:00, New York 12:00–21:00. A box is the high and low of the candles inside those hours, for that day. London and New York overlap on purpose.",
        "Boxes are drawn on 1h and below. On 4h and 1D a candle is wider than a session.",
      ],
    },
  },
  {
    id: "plan",
    title: { sq: "Plani i tregtisë", en: "The trade plan" },
    body: {
      sq: [
        "Hyrja është hapja e qiririt pas sinjalit, e përkeqësuar me spread-in e shënuar te simboli. Nuk mbushim te mbyllja që sapo e matëm.",
        "Stopi është tej swing-ut që mbron tregtinë (swing-u i fundit i konfirmuar kundër drejtimit), plus një hap i vogël. Objektivat janë zgjatje Fib e asaj këmbe: pika 0 te swing-u, pika 1 te niveli i thyer, pastaj 1.618, 2.0 dhe 2.618. I ndryshon te llogaria.",
        "RR është (objektivi − hyrja) / (hyrja − stopi). Për shkak të kësaj gjeometrie, TP1 shpesh është nën 1R. Pips dhe loti dalin nga rreziku në dollarë. Ari: 0.10 çmim = 1 pip = 10$ në 1.00 lot. BTC: 1 pikë = 1$ për 1 BTC.",
        "Shiko ekspozimin. Një stop i ngushtë me rrezik 30$ mund të kërkojë një pozicion shumë më të madh se llogaria 4000$.",
      ],
      en: [
        "Entry is the open of the candle after the signal, worsened by the spread listed for the symbol. We do not fill at the close we just measured.",
        "The stop is beyond the swing that protects the trade, plus a small buffer. Targets are fib extensions of that leg: 0 at the swing, 1 at the broken level, then 1.618, 2.0, and 2.618. You can change the ratios in Account.",
        "RR is (target − entry) / (entry − stop). Because of this geometry, TP1 is often under 1R. Pips and lots come from the dollar risk. Gold: 0.10 of price = 1 pip = $10 on 1.00 lot. BTC: 1 point = $1 per 1 BTC.",
        "Read the exposure. A tight stop with $30 of risk can require a position much larger than a $4,000 account.",
      ],
    },
  },
  {
    id: "filters",
    title: { sq: "Filtrat", en: "The filters" },
    body: {
      sq: [
        "Çdo filtër është një ndërprerës. Shpjegimi i shkurtër është nën të. Të gjithë filtrat e ndezur duhet të kalojnë njëkohësisht.",
        "«Sinjal i fortë» nuk është një notë e fshehur. Është prirja e kohëve të larta plus sweep ose FVG.",
        "Krahasimi poshtë listës e rindiz secilin filtër mbi të njëjtit qirinj dhe tregon fitoret, PF, mesataren R, numrin e tregtive dhe tërheqjen. Zgjidh sipas tabelës, jo sipas emrit të filtrit.",
      ],
      en: [
        "Each filter is a switch. The short explanation is under it. Every switch that is on must pass.",
        "Strong signal is not a hidden score. It is higher-timeframe trend plus a sweep or an FVG.",
        "The comparison under the list reruns each filter on the same candles and shows wins, profit factor, average R, trade count, and drawdown. Choose from the table, not from the filter's name.",
      ],
    },
  },
  {
    id: "backtest",
    title: { sq: "Si të lexosh testin", en: "How to read the backtest" },
    body: {
      sq: [
        "Testi merr një pozicion në një kohë. Hyn te hapja tjetër. Nëse stopi dhe objektivi preken në të njëjtin qiri, regjistrohet humbje. Nëse pas 80 qirinjve asnjëri s’është prekur, mbyllet te ajo mbyllje dhe quhet skadim, jo fitore.",
        "PF është fitimi bruto në R pjesëtuar me humbjen bruto në R. Mesatarja R është ajo që mbetet për tregti pas spread-it. Tërheqja është rënia më e madhe nga një majë e kurbës në R.",
        "Mostër prej dhjetëra tregtish është e hollë. Një filtër që duket më i mirë këtu mund të jetë rast. Tabela është për këtë histori të ngarkuar, jo për vitin tjetër.",
      ],
      en: [
        "The test takes one position at a time. It enters at the next open. If the stop and the target are both touched on the same candle, it is a loss. If neither is touched after 80 candles, it closes there and counts as expired, not as a win.",
        "Profit factor is gross winning R divided by gross losing R. Average R is what remains per trade after the spread. Drawdown is the largest drop from a peak of the R curve.",
        "A few dozen trades is a thin sample. A filter that looks better here can be chance. The table is this loaded history, not next year.",
      ],
    },
  },
  {
    id: "phone",
    title: { sq: "Telefoni dhe njoftimet", en: "The phone and alerts" },
    body: {
      sq: [
        "Grafiku zmadhohet me dy gishta dhe tërhiqet me një. Vizatimi fik zvarritjen derisa të kthehesh te «Lëviz».",
        "Njoftimi del vetëm për sinjal të ri, pasi qiriu është mbyllur, dhe vetëm ndërsa faqja është e hapur ose sapo e ke lënë. Nuk ka shërbim që të dërgon mesazh kur telefoni është i mbyllur.",
        "Për ta hapur si aplikacion: Share, pastaj Shtoje në ekranin kryesor.",
      ],
      en: [
        "Pinch to zoom the chart and drag to pan. Drawing turns panning off until you return to Move.",
        "An alert fires only for a new signal, after the candle has closed, and only while the page is open or was just backgrounded. Nothing messages you when the phone is asleep.",
        "To open it as an app: Share, then Add to Home Screen.",
      ],
    },
  },
];
