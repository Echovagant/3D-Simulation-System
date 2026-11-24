import { nextTick, onBeforeUnmount, watch, type Ref } from 'vue'

/**
 * 弹窗可访问性：焦点移入/归还、Tab 环留在弹窗内、Esc 关闭、背景滚动锁定。
 *
 * 为什么不用原生 <dialog>：现有弹窗的遮罩/尺寸/滚动样式都挂在
 * `.modal-backdrop` / `.modal-content` 上，改成原生 dialog 要重写整套视觉；
 * 这里只补行为，DOM 结构与样式不动。
 */
export interface DialogA11yOptions {
  /** 弹窗是否打开（通常是 v-if 绑定的同一个 ref） */
  isOpen: () => boolean
  /** 弹窗面板元素（带 role="dialog" 的那个） */
  dialogRef: Ref<HTMLElement | null>
  /** Esc / 关闭时调用，通常把 isOpen 置 false */
  onClose: () => void
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * 弹窗可以叠加（模型详情上再开 3D 预览）：只有栈顶弹窗响应 Esc/Tab，
 * 滚动锁按打开数量计数——上层关掉时下层继续锁着，不会闪一下可滚动。
 */
const dialogStack: symbol[] = []
let scrollLockCount = 0
let savedOverflow = ''
let savedPaddingRight = ''

function lockBodyScroll(): void {
  if (scrollLockCount === 0) {
    savedOverflow = document.body.style.overflow
    savedPaddingRight = document.body.style.paddingRight
    const scrollbar = window.innerWidth - document.documentElement.clientWidth
    document.body.style.overflow = 'hidden'
    if (scrollbar > 0) document.body.style.paddingRight = `${scrollbar}px`
  }
  scrollLockCount += 1
}

function unlockBodyScroll(): void {
  scrollLockCount = Math.max(0, scrollLockCount - 1)
  if (scrollLockCount === 0) {
    document.body.style.overflow = savedOverflow
    document.body.style.paddingRight = savedPaddingRight
  }
}

export function useDialogA11y({ isOpen, dialogRef, onClose }: DialogA11yOptions): void {
  const token = Symbol('dialog')
  let active = false
  let previousFocus: HTMLElement | null = null

  const focusables = (): HTMLElement[] => {
    const root = dialogRef.value
    if (!root) return []
    return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => el.getClientRects().length > 0,
    )
  }

  const onKeydown = (event: KeyboardEvent): void => {
    // 叠加弹窗只有栈顶响应：下层不抢 Esc，也不把 Tab 环锁在自己身上
    if (!isOpen() || dialogStack[dialogStack.length - 1] !== token) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab') return

    const root = dialogRef.value
    const items = focusables()
    const current = document.activeElement as HTMLElement | null

    if (items.length === 0) {
      event.preventDefault()
      root?.focus()
      return
    }

    const first = items[0]
    const last = items[items.length - 1]

    // 焦点跑出弹窗（例如点了遮罩后 activeElement 回到 body）：拉回第一个可聚焦项
    if (!root || !current || !root.contains(current)) {
      event.preventDefault()
      first.focus()
      return
    }
    if (event.shiftKey && (current === first || current === root)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && current === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const activate = async (): Promise<void> => {
    if (active) return
    active = true
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogStack.push(token)
    lockBodyScroll()

    document.addEventListener('keydown', onKeydown, true)
    await nextTick()
    const root = dialogRef.value
    if (!root) return
    const target = focusables()[0] ?? root
    target.focus()
  }

  const deactivate = (): void => {
    if (!active) return
    active = false
    const wasTop = dialogStack[dialogStack.length - 1] === token
    const index = dialogStack.indexOf(token)
    if (index >= 0) dialogStack.splice(index, 1)
    document.removeEventListener('keydown', onKeydown, true)
    unlockBodyScroll()
    // 只有栈顶弹窗关闭时才把焦点还回去；下层关闭时焦点应留在上层弹窗里
    if (wasTop) previousFocus?.focus?.()
    previousFocus = null
  }

  watch(
    isOpen,
    (open) => {
      if (open) void activate()
      else deactivate()
    },
    { immediate: true },
  )

  onBeforeUnmount(deactivate)
}
