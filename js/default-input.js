// 由 data/run-input.json 派生（仅 file:// 直接打开时兜底；经 start.sh 启动读取 JSON 原件）
export const DEFAULT_INPUT = {
  "schema": "gear-run-input@1",
  "name": "五挡齿轮组可复现输入 · 全油门直线试车",
  "seed": 20261203,
  "reproducibility": "固定步长 + 关键帧踏板；引擎不含随机数。同一调校重复试跑得到逐点一致的转速/车速交点与换挡记录。",
  "fixedDtS": 0.008333333333333333,
  "maxTimeS": 45,
  "trackLengthM": 1800,
  "startSpeedMps": 0,
  "pedal": {
    "mode": "keyframe-linear",
    "keyframes": [
      { "t": 0, "pedal": 1.0 }
    ]
  },
  "shift": {
    "mode": "game-auto-five-speed",
    "initGear": 1,
    "upshiftAtRpm": "vehicle.shiftRpm",
    "shiftDurationS": 0.16,
    "driveTorqueFactorDuringShift": 0.0
  },
  "routeMarkersM": [0, 100, 200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800],
  "checks": [
    "locked 样本满足 n_engine = v * 60 * gearRatio * finalDrive / (pi * wheelDiameter)",
    "一挡断油点手算极速与一挡换挡落点互标",
    "仅改五挡时一至四挡换挡记录与分段计时逐值不变"
  ]
}
;
