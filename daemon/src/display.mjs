import { ensureWin32Bindings } from './native.mjs';

const HWND_BROADCAST = 0xffff;
const WM_SYSCOMMAND = 0x0112;
const SC_MONITORPOWER = 0xf170;
const MONITOR_OFF = 2;
const MONITOR_ON = -1;

/**
 * 只熄屏不锁屏：向系统广播 SC_MONITORPOWER。
 * 不锁屏、不睡眠、不注销；动鼠标/按键即唤醒回桌面。
 */
export function setMonitorPower(on, bindings = null) {
  const { user32 } = bindings ?? ensureWin32Bindings();
  const ok = user32.PostMessageW(
    HWND_BROADCAST,
    WM_SYSCOMMAND,
    SC_MONITORPOWER,
    on ? MONITOR_ON : MONITOR_OFF
  );
  return { ok: Boolean(ok), displayOn: Boolean(on) };
}

export function displayOff(bindings = null) {
  return setMonitorPower(false, bindings);
}
