// 自动生成自 scenarios/mini-equal-level.json（npm run build:mini），请勿手改
(function (global) {
  const data = {
  "schema": "wetland-mini/v1",
  "id": "mini-equal-level",
  "title": "同终点水位、异淹水历程的练习小样",
  "subtitle": "两块同床面小盆地：学习段末水位相同，只有浸泡历史和根系存活不同",
  "description": "两块小盆地沿用 wetland-meadow 的 mw_c（A）/ uw_a（B）真实面积、容量与群落实参，床面统一抬高到 1.30 m，因此同一水位就是同一水面高程。学习段（d0-9）只给 A 下雨 4 天（B 初始等深起跳、不再补水），A 连续受淹超过 3 天触发根系失活并切换；随后 A 用闸板排空到与 B 恰好齐平（0.18 m），形成“终点水位相同、淹水历程不同”的一对地块。接续段（d10-19）同一场雨落下，A 因下季有效蓄洪容量按根系存活下调而先蓄满，B 水位更高——差额可逐项回查。",
  "calibration": {
    "method": "tools/build-mini.mjs 先复刻真实参数、再二分标定闸板 k 使学习段末两盆地水位相等",
    "learnDays": 10,
    "continueDays": 10,
    "startDepth": {
      "A": 0.18,
      "B": 0.18
    },
    "gateK": 2.6228,
    "learnEndDepth": 0.18
  },
  "time": {
    "dayStep": 1,
    "horizonDays": 20,
    "seasonDays": 10,
    "seasonLabels": [
      "学习段（d0-9，制造不同淹水历程）",
      "接续段（d10-19，同一场雨对照蓄水）"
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
    "note": "小样沿用真实微步进设置"
  },
  "vegetationDynamics": {
    "capacityFeedback": true,
    "rootLossFactor": 0.82,
    "note": "练习小样显式开启“根系存活 → 下季蓄洪容量”反馈；主场景 wetland-meadow 默认关闭以保持历史标定。"
  },
  "cells": [
    {
      "id": "A",
      "name": "小盆地 A（用 mw_c 真实参数：容量最低最敏感）",
      "zone": "low-meadow",
      "zoneLabel": "低洼草甸",
      "order": 0,
      "x": 0,
      "bed": 1.3,
      "area": 120,
      "capDepth": 0.24,
      "vegetation": {
        "type": "meadow-grass",
        "label": "草甸·禾草",
        "tolDepth": 0.15,
        "tolDays": 3,
        "regrowDays": 5,
        "note": "出口闸板前最后一块；第 9 天最先过阈、第 10 天蓄满漫溢；拉起闸板后最先退水恢复"
      }
    },
    {
      "id": "B",
      "name": "小盆地 B（用 uw_a 真实参数：容量最高）",
      "zone": "upstream-wetland",
      "zoneLabel": "上游湿地",
      "order": 1,
      "x": 1,
      "bed": 1.3,
      "area": 80,
      "capDepth": 0.4,
      "vegetation": {
        "type": "reed",
        "label": "湿地芦苇群落",
        "tolDepth": 0.29,
        "tolDays": 18,
        "regrowDays": 6,
        "note": "耐淹水深最高；主脉冲第 12 天短暂过阈，退水后较早回到适宜水深"
      }
    }
  ],
  "edges": [
    {
      "id": "overtop-A-out",
      "from": "A",
      "to": "OUT",
      "kind": "spill-out"
    }
  ],
  "gate": {
    "id": "gate-mini",
    "cell": "A",
    "to": "OUT",
    "label": "A 盆地排水闸",
    "k": 2.6228,
    "opening": 0,
    "openingMin": 0,
    "openingMax": 1
  },
  "forcing": {
    "evapMmPerDay": 0,
    "activePlan": "history",
    "rainPlans": {
      "history": {
        "label": "学习段：仅 A 受淹 4 天（B 等深起跳，不再补水）",
        "kind": "differential-soak",
        "segments": [
          {
            "start": 0,
            "end": 4,
            "mmPerDay": 100,
            "cells": [
              "A"
            ]
          }
        ],
        "note": "只给 A 下雨；A 从 0.18 m 升到容量并连续受淹，B 保持 0.18 m 起跳水深。d4 起 A 开闸排空，至 d10 与 B 齐平。"
      },
      "next": {
        "label": "接续段：同一场雨（150 mm/day × 2 天）",
        "kind": "equal-next-rain",
        "segments": [
          {
            "start": 0,
            "end": 2,
            "mmPerDay": 150
          }
        ],
        "note": "两地收到完全相同的降雨输入；差异只来自学习段留下的根系存活状态。"
      },
      "rechannel": {
        "label": "撤销改渠：恢复学习段同样只淋 A",
        "kind": "rechannel-revert",
        "segments": [
          {
            "start": 0,
            "end": 4,
            "mmPerDay": 100,
            "cells": [
              "A"
            ]
          }
        ],
        "note": "把“改渠”改回只淋 A，用同一段历史重演学习段。"
      }
    }
  },
  "story": {
    "learnDays": 10,
    "continueDays": 10,
    "soakPair": [
      "A",
      "B"
    ],
    "sequence": "d0-3 A 单独受淹 4 天并在 d2 触发切换；d4 起 A 开闸排空；d10 两地水位恰好同为 0.18 m；",
    "note": "接续段只看“同一场雨”前后；把 gate.opening 改回 0 即“撤销改渠”，学习段可原样重演（此时 A 停在 0.24 m，不再齐平）。"
  },
  "practice": {
    "rechannelPath": "gate.opening",
    "rechannelBaseline": 0,
    "rechannelVariant": 1,
    "note": "不排水（gate=0）时 A 学段末停在自身容量 0.24 m，两盆地不再齐平；排水（gate>0）才造出同终点水位 0.18 m。"
  },
  "theory": {
    "learnEnd": "学习段末两地水深均为 0.18 m（水面 1.48 m），A 累计受淹 10 天并在 d2 切换，B 累计受淹 0 天、根系存活",
    "continue": "接续段同一场雨：A 有效容量 28.8 × 0.82 = 23.6 m³，B 完整 32.0 m³；A 先蓄满，B 水位高 0.353 m",
    "rechannel": "只淋 A、gate 拉回 0 → 学习段末逐位重演 A=B=0.18 m"
  },
  "annotations": {
    "file": "scenarios/mini-equal-level-annotations.json",
    "note": "人工标注的区域积水剖面与差异回查，见 annotations。"
  }
};
  if (typeof module === 'object' && module.exports) module.exports = data;
  if (global) global.WetlandMiniScenario = data;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
