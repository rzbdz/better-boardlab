// @vitest-environment jsdom
/**
 * Liquid Modern: the glass, the wallpaper, and the 外观 controls. The page is Modern copied; what this file is about is
 * what was added — one strength that scales every pane's film, rim, sheen and blur, a wallpaper blurred once behind the
 * page (never a backdrop-filter per pane), a picture a person brings, and the module's controls found in 外观.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { resetMock } from './frontend-setup.ts'

const MOD = 'boardlab.liquid-modern.look'
const stored = () => { try { return JSON.parse(localStorage.getItem(MOD) ?? 'null') } catch { return null } }

beforeAll(() => {
  document.body.innerHTML = '<div id="root"></div>'
})

afterEach(() => { try { localStorage.clear() } catch { /* a test's storage is gone already */ } })

describe('liquid glass', () => {
  it('scales the film, the rim, the blur and the roundness with one number, and removes them at zero', async () => {
    const { glassOf } = await import('../frontends/liquid-modern/liquid.ts')
    const off = glassOf(0), mid = glassOf(62), full = glassOf(100)
    expect(off.blur).toBe(0)
    expect(off.film).toBeCloseTo(0.10, 3)
    expect(mid.film).toBeGreaterThan(off.film)
    expect(full.film).toBeGreaterThan(mid.film)
    expect(full.rim).toBeGreaterThan(mid.rim)
    expect(full.sheen).toBeGreaterThan(mid.sheen)
    expect(full.blur).toBeGreaterThan(mid.blur)
    expect(full.radius).toBeGreaterThan(mid.radius)
    // The page's ground thins as the glass thickens: a fuller pane says more of the picture, never less.
    expect(full.ground).toBeLessThan(off.ground)
    // A strength outside the range is held at the ends, not extrapolated.
    expect(glassOf(-20).film).toBe(off.film)
    expect(glassOf(400).film).toBe(full.film)
  })

  it('draws the strength as custom properties the page reads, and the top bar’s live blur follows it', async () => {
    const { applyGlass, barBlur } = await import('../frontends/liquid-modern/liquid.ts')
    const root = document.createElement('div')
    applyGlass(root, 80)
    expect(root.style.getPropertyValue('--lg-strength')).toBe('80')
    expect(Number(root.style.getPropertyValue('--lg-film'))).toBeGreaterThan(0)
    expect(root.style.getPropertyValue('--lg-blur')).toMatch(/^\d+px$/)
    expect(root.style.getPropertyValue('--lg-bar-blur')).toBe(`${barBlur(80)}px`)
    // At zero there is no blur for the bar to borrow either: the look can be turned off entirely.
    expect(barBlur(0)).toBe(0)
    applyGlass(root, 0)
    expect(root.style.getPropertyValue('--lg-blur')).toBe('0px')
  })

  it('paints the wallpaper once behind the page, blurred there rather than by every pane', async () => {
    const { setWallpaper } = await import('../frontends/liquid-modern/liquid.ts')
    setWallpaper('assets/everest.webp', 'assets/everest-blur.webp')
    const wall = document.querySelector('.lg-wall') as HTMLElement
    expect(wall).toBeTruthy()
    expect(wall.style.display).toBe('block')
    expect(wall.style.backgroundImage).toContain('everest-blur.webp')
    const picture = wall.firstElementChild as HTMLElement
    expect(picture.style.backgroundImage).toContain('everest.webp')
    // One layer, reused: a second call does not add another.
    setWallpaper('data:image/jpeg;base64,AAAA')
    expect(document.querySelectorAll('.lg-wall').length).toBe(1)
    expect((wall.firstElementChild as HTMLElement).style.backgroundImage).toContain('data:image/jpeg')
    // None hides it rather than leaving a bare dark layer.
    setWallpaper(null)
    expect(wall.style.display).toBe('none')
  })

  it('repairs a stored look: a bad strength is clamped, an unknown wallpaper becomes the shipped one, a missing picture the same', async () => {
    const { normalize } = await import('../frontends/liquid-modern/settings.ts')
    expect(normalize({ glass: 400, wall: 'everest', custom: null })).toEqual({ glass: 100, wall: 'everest', custom: null })
    expect(normalize({ glass: -9, wall: 'lava', custom: null })).toEqual({ glass: 0, wall: 'everest', custom: null })
    // "My picture" with nothing kept is the shipped photograph: the choice needs something to show.
    expect(normalize({ glass: 40, wall: 'custom', custom: null })).toEqual({ glass: 40, wall: 'everest', custom: null })
    expect(normalize('nonsense')).toEqual({ glass: 62, wall: 'everest', custom: null })
  })

  it('reads the module’s defaults from the element it offers, so a module upgrade can move the default look', async () => {
    const { defaultsOf } = await import('../frontends/liquid-modern/settings.ts')
    expect(defaultsOf({ defaults: { glass: 35, wall: 'none', custom: null } })).toEqual({ glass: 35, wall: 'none', custom: null })
    // A module that says nothing useful leaves the page's own defaults.
    expect(defaultsOf(undefined)).toEqual({ glass: 62, wall: 'everest', custom: null })
    expect(defaultsOf({ defaults: { glass: 'a lot' } }).glass).toBe(62)
  })

  it('offers the glass strength and the wallpaper in 外观, applies them at once, and keeps them in this browser', async () => {
    resetMock()
    const { UIProvider } = await import('../frontends/modern/kit.tsx')
    const { AppearanceElement } = await import('../frontends/liquid-modern/appearance.tsx')
    const { startLook } = await import('../frontends/liquid-modern/look.ts')
    startLook()
    render(<UIProvider><AppearanceElement data={{ defaults: { glass: 62, wall: 'everest', custom: null } }} /></UIProvider>)
    const range = await screen.findByLabelText('玻璃强度') as HTMLInputElement
    expect(range.value).toBe('62')
    act(() => { fireEvent.change(range, { target: { value: '88' } }) })
    await waitFor(() => expect(stored()?.glass).toBe(88))
    // The strength is on the page, not only in the store: every pane reads it from here.
    expect(document.documentElement.style.getPropertyValue('--lg-strength')).toBe('88')
    // The wallpapers are offered by name; picking none hides the picture behind the panes.
    act(() => { fireEvent.click(screen.getByText('不要壁纸')) })
    await waitFor(() => expect(stored()?.wall).toBe('none'))
    expect((document.querySelector('.lg-wall') as HTMLElement).style.display).toBe('none')
    act(() => { fireEvent.click(screen.getByText('珠穆朗玛峰')) })
    await waitFor(() => expect(stored()?.wall).toBe('everest'))
    expect((document.querySelector('.lg-wall') as HTMLElement).style.display).toBe('block')
    expect(screen.getByText(/CC BY-SA 2.0/)).toBeTruthy()
  })
})

describe('the liquid-modern page', () => {
  it('is a whole page of its own, registered beside Modern, and Modern’s own file is untouched by it', async () => {
    const { readFileSync } = await import('node:fs')
    const root = process.cwd()
    const list = JSON.parse(readFileSync(`${root}/frontends/frontends.json`, 'utf8'))
    expect(list.frontends.map((f: { name: string }) => f.name)).toEqual(['modern', 'liquid-modern'])
    expect(list.default).toBe('modern')
    // Its own stylesheet, after Modern's: the look is added, the layout is Modern's.
    const html = readFileSync(`${root}/frontends/liquid-modern/index.html`, 'utf8')
    expect(html.indexOf('styles.css')).toBeLessThan(html.indexOf('theme.css'))
  })

  it('draws the module’s appearance element where the module puts its view, and Modern draws its fallback instead', async () => {
    const { custom, text } = await import('../src/ui/contract.ts')
    const element = custom('liquid-modern.appearance', { defaults: { glass: 62, wall: 'everest', custom: null } }, [text('去 liquid-modern 页面调', 'neutral')])
    // This page knows the element and draws its controls.
    const { AppearanceElement } = await import('../frontends/liquid-modern/appearance.tsx')
    expect(AppearanceElement).toBeTypeOf('function')
    // Every other frontend draws what the element carries for them: its fallback, never blank.
    expect(element.fallback.length).toBe(1)
    expect(element.fallback[0]).toMatchObject({ kind: 'text' })
  })

  it('opens with the shipped wallpaper and the theme’s default strength, before anyone chooses', async () => {
    // A fresh load of the page, not the store an earlier test in this file already changed.
    vi.resetModules()
    const { startLook, look } = await import('../frontends/liquid-modern/look.ts')
    startLook()
    expect(look()).toEqual({ glass: 62, wall: 'everest', custom: null })
    expect(document.documentElement.style.getPropertyValue('--lg-strength')).toBe('62')
    expect((document.querySelector('.lg-wall') as HTMLElement).style.backgroundImage).toContain('everest-blur.webp')
  })
})
