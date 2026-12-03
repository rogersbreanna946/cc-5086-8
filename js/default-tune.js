// 由 data/first-car.tune.json 派生（仅用于 file:// 直接打开时的兜底；经 start.sh 启动时始终读取 JSON 原件）
export const DEFAULT_TUNE = {
  "schema": "gear-ratio-tune@1",
  "carId": "first-car",
  "carName": "首辆车 · 五挡测试车",
  "description": "首辆车的传动比调校文件。所有挡位统一按滑块百分比(0-100)存储，实际齿比 = minRatio + sliderPercent/100 * (maxRatio-minRatio)。",
  "storage": {
    "mode": "slider-percent",
    "percentMin": 0,
    "percentMax": 100,
    "mappingFormula": "ratio = minRatio + (sliderPercent / 100) * (maxRatio - minRatio)"
  },
  "vehicle": {
    "massKg": 1180,
    "wheelDiameterMm": 620,
    "finalDriveRatio": 3.9,
    "idleRpm": 900,
    "shiftRpm": 7200,
    "fuelCutRpm": 7200,
    "fuelCutRecoveryRpm": 6950,
    "drivetrainEfficiency": 0.92,
    "rollingResistanceCoefficient": 0.015,
    "aerodynamicDragAreaM2": 0.72,
    "airDensityKgM3": 1.225,
    "gravityMps2": 9.81
  },
  "engineTorqueCurveNm": [
    [800, 120],
    [1200, 168],
    [2000, 206],
    [2800, 226],
    [3600, 235],
    [4400, 239],
    [5000, 234],
    [5600, 222],
    [6200, 202],
    [6700, 178],
    [7200, 152]
  ],
  "torqueBandRpm": [3000, 6000],
  "shiftLandingBandRpm": [3200, 6200],
  "gears": [
    {
      "gear": 1,
      "name": "一挡",
      "sliderPercent": 56,
      "minRatio": 2.80,
      "maxRatio": 4.20,
      "ratio": 3.584,
      "rangeNote": "一挡滑块可映射实际齿比区间 2.80(长齿/极速向) – 4.20(短齿/加速向)"
    },
    {
      "gear": 2,
      "name": "二挡",
      "sliderPercent": 50,
      "minRatio": 1.90,
      "maxRatio": 2.80,
      "ratio": 2.35,
      "rangeNote": "二挡滑块可映射实际齿比区间 1.90 – 2.80"
    },
    {
      "gear": 3,
      "name": "三挡",
      "sliderPercent": 50,
      "minRatio": 1.32,
      "maxRatio": 2.00,
      "ratio": 1.66,
      "rangeNote": "三挡滑块可映射实际齿比区间 1.32 – 2.00"
    },
    {
      "gear": 4,
      "name": "四挡",
      "sliderPercent": 50,
      "minRatio": 0.92,
      "maxRatio": 1.45,
      "ratio": 1.185,
      "rangeNote": "四挡滑块可映射实际齿比区间 0.92 – 1.45"
    },
    {
      "gear": 5,
      "name": "五挡",
      "sliderPercent": 58,
      "minRatio": 0.62,
      "maxRatio": 1.05,
      "ratio": 0.8694,
      "rangeNote": "五挡(末挡)滑块可映射实际齿比区间 0.62(长齿/保极速) – 1.05(短齿/易提前触顶)"
    }
  ],
  "acceptance": {
    "zeroToHundredMaxS": 9.5,
    "topSpeedMinKmh": 220,
    "torqueBandShareMin": 0.4,
    "intersectionResidualMaxRpm": 1.0,
    "firstHandCalcTolerancePct": 1.0
  }
}
;
