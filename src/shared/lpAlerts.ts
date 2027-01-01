export const alertLabels = {
  range_up: 'Harga di atas rentang', range_down: 'Harga di bawah rentang', range_back: 'Harga kembali dalam rentang',
  range_near_low: 'Mendekati batas bawah', range_near_high: 'Mendekati batas atas',
  take_profit: 'Target profit tercapai', stop_loss: 'Batas rugi tercapai', trailing: 'Batas drawdown tercapai', fee: 'Target fee tercapai',
  order_near: 'Mendekati target limit order', order_partial: 'Limit order terisi sebagian',
  order_full: 'Limit order terisi penuh', order_withdraw: 'Limit order menunggu penarikan',
  order_cancel: 'Limit order dibatalkan', order_close: 'Limit order ditutup',
  near_support: 'Mendekati support', support_touch: 'Support tersentuh', support_break: 'Support ditembus',
  support_reclaim: 'Harga kembali di atas support', trend_flip: 'Perubahan tren terkonfirmasi',
  recovered: 'Sumber data pulih',
  new_pool: 'Pool baru memenuhi kriteria', stale: 'Sumber data terlambat', delivery: 'Pengiriman push gagal', test: 'Tes notifikasi FinTrack',
} as const;
export type AlertType = keyof typeof alertLabels;
export const amountRules = ['takeProfit', 'stopLoss', 'trailing', 'fee'] as const;
export const alertUnits = ['pct', 'usd', 'sol', 'idr'] as const;
export type AlertUnit = typeof alertUnits[number];
export type AlertSettings = {
  enabled: boolean; private: boolean; types: Partial<Record<AlertType, boolean>>;
  rangePct: number; orderPct: number; supportPct: number; hysteresis: number; cooldown: number;
  unit: 'usd' | 'sol' | 'pct'; takeProfit: number | null; stopLoss: number | null; trailing: number | null;
  fee: number | null; units?: Partial<Record<typeof amountRules[number], AlertUnit>>;
  healthGrace?: number; healthFailures?: number;
};
export const alertDefaults: AlertSettings = {
  enabled: true, private: true, types: { new_pool: false }, rangePct: 2, orderPct: 2, supportPct: 5,
  hysteresis: 0.25, cooldown: 60, unit: 'pct', takeProfit: 3, stopLoss: null, trailing: null, fee: null,
};
export const lpAlertPath = '/#/portofolio/lp-center';
