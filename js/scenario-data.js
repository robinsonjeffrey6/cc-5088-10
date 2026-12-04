// 自动生成自 scenarios/wetland-meadow.json（npm run build:scenario），请勿手改
(function (global) {
  const data = {
  "schema": "wetland-scenario/v1",
  "id": "wetland-meadow",
  "title": "上游湿地 × 低洼草甸（练习场景）",
  "subtitle": "少量地块的连续水量账与淹水计时对照",
  "description": "同一地形上布置上游湿地 3 块与低洼草甸 3 块共 6 个地块。降雨、储水、溢流、侧向连通与蒸发共同决定各地块水深；淹水时长超过植被耐淹时长阈值时植被状态切换。出口设可拉动闸板。参数已按主脉冲标定：guided 雨型第 11 天 uw_c 与 mw_a 同日越过耐淹水深，第 12 天 uw_c 到达蓄洪容量溢流点。",
  "calibration": {
    "method": "tools/calibrate.mjs 扫描主脉冲强度后，按逐日水深轨迹标定 tolDepth 与 capDepth",
    "anchorDay": 11,
    "overflowDay": 12,
    "gatePullDay": 14
  },
  "time": {
    "dayStep": 1,
    "horizonDays": 120,
    "seasonDays": 30,
    "seasonLabels": [
      "第一季（雨汛·同阈）",
      "第二季（停雨退水）",
      "第三季（植被恢复）",
      "第四季（复核平衡）"
    ]
  },
  "units": {
    "bed": "m（统一高程基准）",
    "depth": "m",
    "area": "m²",
    "volume": "m³",
    "rain": "mm/day",
    "evap": "mm/day"
  },
  "solver": {
    "mode": "step",
    "substeps": 12,
    "note": "step=固定微步进；segment=在溢流点切段（自适应切到蓄满时刻）。两种模式都做逐日复账，峰值差异 <1e-6 m。"
  },
  "cells": [
    {
      "id": "uw_a",
      "name": "上游湿地·高埠块",
      "zone": "upstream-wetland",
      "zoneLabel": "上游湿地",
      "order": 0,
      "x": 0,
      "bed": 1.4,
      "area": 80,
      "capDepth": 0.4,
      "vegetation": {
        "type": "reed",
        "label": "湿地芦苇群落",
        "tolDepth": 0.29,
        "tolDays": 18,
        "regrowDays": 12,
        "note": "耐淹水深最高；主脉冲第 12 天短暂过阈，退水后较早回到适宜水深"
      }
    },
    {
      "id": "uw_b",
      "name": "上游湿地·中块",
      "zone": "upstream-wetland",
      "zoneLabel": "上游湿地",
      "order": 1,
      "x": 1,
      "bed": 1.24,
      "area": 90,
      "capDepth": 0.34,
      "vegetation": {
        "type": "reed-sedge",
        "label": "芦苇-苔草过渡群落",
        "tolDepth": 0.27,
        "tolDays": 16,
        "regrowDays": 11,
        "note": "蓄洪容量水深 0.34 略高于耐淹阈值 0.27，阈值先触发、容量后溢流"
      }
    },
    {
      "id": "uw_c",
      "name": "上游湿地·口块",
      "zone": "upstream-wetland",
      "zoneLabel": "上游湿地",
      "order": 2,
      "x": 2,
      "bed": 1.08,
      "area": 90,
      "capDepth": 0.3,
      "vegetation": {
        "type": "sedge",
        "label": "湿生苔草群落",
        "tolDepth": 0.23,
        "tolDays": 14,
        "regrowDays": 10,
        "note": "锚点地块：第 11 天与 mw_a 同日过阈；第 12 天蓄满 0.30 m 并向 mw_a 溢流"
      }
    },
    {
      "id": "mw_a",
      "name": "低洼草甸·西块",
      "zone": "low-meadow",
      "zoneLabel": "低洼草甸",
      "order": 3,
      "x": 3,
      "bed": 0.92,
      "area": 100,
      "capDepth": 0.32,
      "vegetation": {
        "type": "meadow-sedge",
        "label": "低洼草甸·苔草",
        "tolDepth": 0.21,
        "tolDays": 12,
        "regrowDays": 10,
        "note": "锚点地块：第 11 天与 uw_c 同日过阈；汇纳 uw_c 溢流，淹水时长超过 12 天会切换为退化态"
      }
    },
    {
      "id": "mw_b",
      "name": "低洼草甸·中块",
      "zone": "low-meadow",
      "zoneLabel": "低洼草甸",
      "order": 4,
      "x": 4,
      "bed": 0.8,
      "area": 110,
      "capDepth": 0.28,
      "vegetation": {
        "type": "meadow",
        "label": "草甸·小叶樟",
        "tolDepth": 0.18,
        "tolDays": 9,
        "regrowDays": 8,
        "note": "阈值敏感，第 10 天先于锚点过阈；淹水时长直接驱动状态切换"
      }
    },
    {
      "id": "mw_c",
      "name": "低洼草甸·闸前块",
      "zone": "low-meadow",
      "zoneLabel": "低洼草甸",
      "order": 5,
      "x": 5,
      "bed": 0.66,
      "area": 120,
      "capDepth": 0.24,
      "vegetation": {
        "type": "meadow-grass",
        "label": "草甸·禾草",
        "tolDepth": 0.15,
        "tolDays": 7,
        "regrowDays": 7,
        "note": "出口闸板前最后一块；第 9 天最先过阈、第 10 天蓄满漫溢；拉起闸板后最先退水恢复"
      }
    }
  ],
  "edges": [
    {
      "id": "spill-uw_a-uw_b",
      "from": "uw_a",
      "to": "uw_b",
      "kind": "spill"
    },
    {
      "id": "spill-uw_b-uw_c",
      "from": "uw_b",
      "to": "uw_c",
      "kind": "spill"
    },
    {
      "id": "spill-uw_c-mw_a",
      "from": "uw_c",
      "to": "mw_a",
      "kind": "spill"
    },
    {
      "id": "spill-mw_a-mw_b",
      "from": "mw_a",
      "to": "mw_b",
      "kind": "spill"
    },
    {
      "id": "spill-mw_b-mw_c",
      "from": "mw_b",
      "to": "mw_c",
      "kind": "spill"
    },
    {
      "id": "seep-uw_a-uw_b",
      "from": "uw_a",
      "to": "uw_b",
      "kind": "seep",
      "seepK": 3
    },
    {
      "id": "seep-uw_b-uw_c",
      "from": "uw_b",
      "to": "uw_c",
      "kind": "seep",
      "seepK": 4
    },
    {
      "id": "seep-uw_c-mw_a",
      "from": "uw_c",
      "to": "mw_a",
      "kind": "seep",
      "seepK": 5
    },
    {
      "id": "seep-mw_a-mw_b",
      "from": "mw_a",
      "to": "mw_b",
      "kind": "seep",
      "seepK": 6
    },
    {
      "id": "seep-mw_b-mw_c",
      "from": "mw_b",
      "to": "mw_c",
      "kind": "seep",
      "seepK": 7
    },
    {
      "id": "overtop-mw_c-out",
      "from": "mw_c",
      "to": "OUT",
      "kind": "spill-out"
    }
  ],
  "gate": {
    "id": "gate-01",
    "cell": "mw_c",
    "to": "OUT",
    "label": "出口闸板",
    "k": 42,
    "opening": 0,
    "openingMin": 0,
    "openingMax": 1,
    "note": "Q = opening × k × sqrt(h)（m³/day，h 为闸前水深 m），逐子步限幅，水量账逐笔记录。"
  },
  "forcing": {
    "evapMmPerDay": 4,
    "activePlan": "guided",
    "rainPlans": {
      "short": {
        "label": "一次短降雨（短涨水后立刻退潮）",
        "kind": "short-burst",
        "segments": [
          {
            "start": 0,
            "end": 2,
            "mmPerDay": 90
          }
        ],
        "note": "单段 2 天共 180 mm 的短暴雨；雨停即拉起闸板（d2 起 opening=1），核对短涨水-立刻退潮的水量平衡与淹水计时。"
      },
      "long": {
        "label": "分段长雨（三段脉冲，峰值/时长对照用）",
        "kind": "segmented-long",
        "segments": [
          {
            "start": 0,
            "end": 3,
            "mmPerDay": 30
          },
          {
            "start": 6,
            "end": 10,
            "mmPerDay": 46
          },
          {
            "start": 16,
            "end": 20,
            "mmPerDay": 40
          }
        ],
        "note": "同一地形上与一次短降雨对照：分段长雨总历时更长，峰值与累计淹没时长显著不同。对照时闸板开度两边保持一致（默认落下）。"
      },
      "guided": {
        "label": "剧情雨型：先行小雨 + 主脉冲（上下游同时过阈后停雨）",
        "kind": "guided-simultaneous",
        "segments": [
          {
            "start": 0,
            "end": 2,
            "mmPerDay": 18
          },
          {
            "start": 8,
            "end": 13,
            "mmPerDay": 70
          }
        ],
        "note": "d0-1 小雨润湿；d8-12 主脉冲 70 mm/day。第 11 天 uw_c(耐淹 0.23m) 与 mw_a(耐淹 0.21m) 同日过阈；第 12 天 uw_c 蓄满 0.30m 并溢流给 mw_a；d13 起降雨暂停，d14 拉动闸板全开进入退水恢复。"
      }
    }
  },
  "story": {
    "gatePullDay": 14,
    "anchorDay": 11,
    "anchorPair": [
      {
        "cell": "uw_c",
        "role": "上游湿地代表（口块）",
        "tolDepth": 0.23
      },
      {
        "cell": "mw_a",
        "role": "低洼草甸代表（西块）",
        "tolDepth": 0.21
      }
    ],
    "crossToleranceDays": 0,
    "sequence": "d0-13 闸板落下（蓄水并等待同阈）；d11 上下游锚点同日过阈；d12 上游口块到达容量溢流点；d13 降雨暂停；d14 拉动闸板到全开；d14-119 退水、蒸发与逐季植被恢复。",
    "shortEbbSequence": "short 雨型 d0-1 降雨（闸板落下），d2 雨停即把闸板拉到全开，形成“短涨水后立刻退潮”。"
  },
  "practice": {
    "title": "练习场景唯一改动点",
    "path": "gate.opening",
    "baseline": 0,
    "variant": 1,
    "label": "出口闸板开度：落下(0) → 拉起全开(1)",
    "instruction": "只修改这一处输入，其余地形、雨型、蒸发、植被参数全部保持不变，并排核对当次峰值、淹没时长与恢复顺序。",
    "comparePlan": "guided",
    "expectedDirection": "variant 相对 baseline：闸排出量增加，mw_c 峰值水深下降，低洼草甸淹水天数减少、植被恢复提前；两侧水量账均闭合且淹水计时与剖面逐日一致。"
  },
  "acceptance": {
    "profilePanel": "ecology.html#accept-profile",
    "ledgerPanel": "ecology.html#accept-ledger",
    "habitatPanel": "ecology.html#accept-habitat",
    "comparePanel": "ecology.html#accept-compare"
  }
};
  if (typeof module === 'object' && module.exports) module.exports = data;
  if (global) global.WetlandScenario = data;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
