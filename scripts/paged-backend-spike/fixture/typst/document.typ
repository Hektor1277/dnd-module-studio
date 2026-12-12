// 中文双栏/全宽/分页 fixture —— Typst 对照实现
// 与 fixture/document.html 内容等价，用于比较第三个后端的表现。
//
// 关键差异：Typst 不是 HTML/CSS 引擎。双栏用 #columns()，全宽块必须把
// 双栏容器“断开 → 放全宽块 → 重新开栏”，没有 CSS column-span 这种自动跨越。
//
// 编译：typst compile --root scripts/paged-backend-spike \
//          --font-path scripts/paged-backend-spike/fixture/fonts \
//          scripts/paged-backend-spike/fixture/typst/document.typ out/typst.pdf

#let chapter = state("chapter", "雾港的低语")

#set page(
  paper: "a4",
  margin: (x: 18mm, y: 22mm),
  numbering: "1 / 1",
  number-align: center,
  header: context {
    set text(size: 7.5pt, fill: rgb("#7a7a7a"))
    grid(
      columns: (1fr, 1fr),
      align(left)[PAGED BACKEND SPIKE],
      align(right)[#chapter.get()],
    )
  },
)

#set text(
  font: ("Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei"),
  size: 10.5pt,
  lang: "zh",
  region: "cn",
)
#set par(
  justify: true,
  leading: 0.72em,
  spacing: 1.15em,
  first-line-indent: (amount: 2em, all: true),
)
#set list(indent: 1.6em, body-indent: 0.6em)
#show quote.where(block: true): it => block(
  width: 100%,
  inset: (left: 3mm, rest: 0mm),
  stroke: (left: 2pt + rgb("#b3a588")),
  above: 3mm,
  below: 3mm,
)[
  #set par(first-line-indent: (amount: 0em, all: false))
  #set text(size: 9.8pt, fill: rgb("#4a4a4a"))
  #it.body
]

#show heading.where(level: 1): it => {
  chapter.update(it.body)
  block(width: 100%, below: 4mm)[
    #set text(size: 20pt, weight: "bold", fill: rgb("#5b1f16"))
    #set par(first-line-indent: (amount: 0em, all: false))
    #it.body
  ]
}
#show heading.where(level: 2): it => block(width: 100%, above: 5mm, below: 2.5mm)[
  #set text(size: 13pt, weight: "bold", fill: rgb("#5b1f16"))
  #it.body
]

#let callout(body) = block(
  width: 100%,
  fill: rgb("#f4efdf"),
  stroke: (left: 2.5pt + rgb("#8a6d3b")),
  inset: (x: 3mm, y: 2.6mm),
  above: 3mm,
  below: 3mm,
  breakable: false,
)[
  #set par(first-line-indent: (amount: 0em, all: false))
  #set text(size: 9.5pt)
  #body
]

// ---------- 第一章 ----------
#block(width: 100%)[
  #heading(level: 1)[雾港的低语]
  #set par(first-line-indent: (amount: 0em, all: false))
  一份用于 HTML/CSS 分页后端对照的原创短例：双栏正文、全宽表格、浮动图、强制分页与中文注脚。
]

#columns(2, gutter: 8mm)[
  潮水在子夜退到最低点，露出港口东侧那条被称作“鲸骨道”的石堤。雾从海面升起，把灯塔的光揉成一团模糊的橙色；守夜人提着一盏鲸油灯，沿着湿滑的台阶往下走，鞋底与青苔之间发出细小的、连续不断的声响。

  本地人相信，雾港的雾并不是天气，而是一种缓慢的呼吸。每当潮位与月亮的角度吻合，雾就会从排水渠里漫上来，先淹没码头最外侧的系缆桩，再顺着石阶一级一级地爬。若有人在这种夜晚听见有人在雾里呼唤自己的名字，最好立刻回到屋里，关紧窗户，并且不要应声。

  #callout[
    *读给玩家的段落*\
    雾在你们脚边翻滚，像一群找不到方向的白色小兽。灯火之外，港口安静得过分：没有海鸟，没有浪声，只有绳索在桅杆上摩擦的 _吱呀_ 声。忽然，雾深处传来一句含糊的问候——用的正是你们中某个人的名字。
  ]

  守夜人的名字叫阿尔文，他已经在雾港工作了十九年。十九年里，他记录过三十七次异常潮汐、五次幽灵船目击，以及一次持续了整整六个小时的“雾中灯火”——那晚，灯塔的光被分成两束，一束照向海面，另一束照向镇子。#footnote[阿尔文的记录本现存于镇公所档案室，编号 M-19，未公开。] 他把这些事都写在一本硬壳账簿里，字迹工整，墨水是渔民家里常见的乌贼墨。

  若要为这场夜里的遭遇设计一次检定，我建议使用感知（察觉）或敏捷（隐匿）二者之一。前者用于在被呼唤之前发现雾中的轮廓，后者用于在不惊动那个东西的情况下穿过石堤。失败并不意味着立即受伤，而是让“它”知道了你的位置。

  镇上的船坞主事柯拉则更实际一些。她只关心三件事：缆绳有没有系牢、灯塔的灯油够不够撑到天亮、以及明天早上能不能照常出海。若冒险者愿意帮忙，她可以给出一个合理的报酬：免费租用一艘单桅渔船，外加两桶咸鱼。
]

// 全宽表格：必须跳出 columns 容器
#block(width: 100%, above: 4mm, below: 3mm, breakable: false)[
  #heading(level: 2)[全宽表格：码头遭遇（d6）]
  #table(
    columns: (auto, 1fr, 2fr),
    align: (center, left, left),
    inset: (x: 2.2mm, y: 1.1mm),
    stroke: 0.4pt + rgb("#9a8f78"),
    fill: (_, y) => if y == 0 { rgb("#efe7d2") },
    table.header([d6], [遭遇], [说明]),
    [1], [争执的渔夫], [两名渔夫在码头争吵，为的是谁能先租到唯一的船。],
    [2], [落水的铜钥匙], [一枚刻着波浪纹的铜钥匙从缆绳缝里滑落，掉进海里。],
    [3], [退潮后的脚印], [滩涂上留下一圈脚印，绕灯塔一周，起点与终点重合。],
    [4], [灯室的钟鸣], [灯塔的灯室里传来一声悠长的钟鸣，但那里并没有钟。],
    [5], [叼着纸条的海鸥], [一只湿透的海鸥停在窗台，嘴里叼着写满字的纸条。],
    [6], [雾中的阿尔文], [守望者的身影出现在雾里，但他并不回答任何问题。],
  )
  #text(size: 8pt, fill: rgb("#666"))[表 1：本表用于验证全宽块在双栏流中的摆位与前后空白。]
]

#columns(2, gutter: 8mm)[
  如果这张表在 PDF 里被压进某一栏、或者把两栏同时截断，那就说明该后端没有正确处理全宽组件。更糟的情况是：全宽组件前出现半页空白，而后端无法解释这块空白从何而来——这正是 LaTeX `multicols` 在老版本中最常见的问题。

  继续向下，我们再验证一次普通段落与列表的混排：

  - 铜钥匙上的波浪纹与灯塔基石上的刻纹一致；
  - 酒馆账本显示，阿尔文在失踪前连续九天购买双份灯油；
  - 柯拉声称自己最后一次见到阿尔文时，后者正在与“一个穿灰斗篷的人”交谈。
]

// ---------- 第二章（强制分页） ----------
#pagebreak()

#heading(level: 1)[第二章 · 帐簿里的潮汐]

#columns(2, gutter: 8mm)[
  本章用于验证强制分页（`break-before: page` 的 Typst 等价物 `#pagebreak()`）、跨页表格表头重复，以及中文注脚在两种后端下的落点。

  账簿的第一页只写了一行字：“今日无雾。”第二页开始出现规律性的数字：潮位、风向、油量、灯芯长度。数字之间偶尔夹着一两个陌生的符号，看起来像是把某个更古老的记号系统硬塞进了阿拉伯数字的行距里。#footnote[这些符号在后来的版本中被转抄成星象符号，可能是误读。]

  把账簿按时间排序之后，一个模式浮现出来：每当“双份灯油”与“东南风”同时出现的第九天，记录就会中断一页。那一页并没有被撕掉，而是整齐地留白，边缘还残留着非常淡的铅笔痕迹，像是有人先画了什么，又小心地擦掉了。

  #quote[
    “灯不是用来照亮海面的。”阿尔文在最后一行这样写，“灯是用来告诉雾里的东西：这里有人醒着。”
  ]

  若角色决定熬夜守灯，可以让所有参与者进行一次体质豁免检定，DC 与当晚的雾浓度有关（12 至 16）。失败者获得一级力竭；成功者则在拂晓时分听见灯塔的铜顶发出一声极轻的、类似叹息的响动。
]

#block(width: 100%, above: 4mm, breakable: false)[
  #heading(level: 2)[跨页长表：油量与潮位记录]
  #table(
    columns: (auto, auto, auto, auto, 1fr),
    align: (center, center, center, center, left),
    inset: (x: 2mm, y: 1.2mm),
    stroke: 0.4pt + rgb("#9a8f78"),
    fill: (_, y) => if y == 0 { rgb("#efe7d2") },
    table.header([日期], [潮位(m)], [风向], [油量(L)], [备注]),
    [九月初一], [1.8], [东南], [4.0], [无雾，海面平静。],
    [九月初二], [1.9], [东南], [4.0], [灯芯偏短，已更换。],
    [九月初三], [2.1], [东], [4.2], [购双份灯油。],
    [九月初四], [2.2], [东], [4.2], [夜里有绳响。],
    [九月初五], [2.2], [东南], [4.4], [购双份灯油。],
    [九月初六], [2.0], [东南], [4.4], [无异常。],
    [九月初七], [1.9], [南], [4.6], [雾起于子夜。],
    [九月初八], [1.8], [南], [4.6], [记录中断一页。],
    [九月初九], [1.8], [东南], [4.9], [购双份灯油。],
    [九月初十], [1.7], [无], [4.9], [“今日无雾。”],
    [九月十一], [1.7], [无], [5.0], [该行字迹变淡。],
    [九月十二], [1.6], [北], [5.0], [账簿此后空白。],
  )
]

#block(width: 100%, above: 4mm, breakable: false)[
  #heading(level: 2)[全宽图版占位]
  #block(
    width: 100%,
    height: 28mm,
    fill: rgb("#e8dfc9"),
    stroke: 0.5pt + rgb("#b3a588"),
    align(center + horizon)[#text(size: 8pt, fill: rgb("#777"))[［全宽图版占位 · 240mm × 28mm］]],
  )
]

#columns(2, gutter: 8mm)[
  最后一段用于确认全宽组件之后的双栏仍然正常起栏。到这里为止，本 fixture 覆盖了页面框、双栏、全宽、强制分页、表头重复、列表、引用、注脚与中文断行九类观察点。
]
