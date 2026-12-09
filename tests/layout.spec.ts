/**
 * The page's forms lay a field out in the form's grid, not in a box of its own: a `<label class="field wide">` must
 * span the row and its input must fill the column. jsdom does no layout, so what is checked is the stylesheet that says
 * so — a rule that narrows such a field (the stylesheet's `.wide` is also a button's "fill the box", whose centring
 * shrank the field's single column to its label) is a real defect, and the one this test exists for.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../frontends/liquid-modern/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** Every rule in the stylesheet whose selector could match an element, as selector and body. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selectors: selector.split(',').map(part => part.trim()), body: body.trim() }))
/** The declarations of every rule matching `selector`, in stylesheet order (specificity is not modelled; a later rule wins). */
const declarations = (selector: string) => rules.filter(rule => rule.selectors.includes(selector)).flatMap(rule => rule.body.split(';').map(part => part.trim()).filter(Boolean))
const value = (selector: string, property: string, fallback = '') => { let found = fallback; for (const declaration of declarations(selector)) { const [name, ...rest] = declaration.split(':'); if (name?.trim() === property) found = rest.join(':').trim() } return found }

describe('the page\'s forms', () => {
  it('lets a wide field fill the form row instead of shrinking to its label', () => {
    // It spans the row…
    expect(value('.form .wide', 'grid-column')).toBe('1/-1')
    // …and nothing sizes it as a box: `justify-content` on the field centres its own single grid column, which
    // collapses that column to the widest word — the 190-pixel textarea under a label in an 800-pixel row.
    expect(value('.field.wide', 'justify-content', 'normal')).toBe('normal')
    expect(value('.field.wide', 'width', 'auto')).not.toMatch(/\d/)
  })

  it('keeps the button\'s centring for buttons only', () => {
    // `.wide` fills its box; centring the contents is a button's need, and a field or a switch row lays its children out
    // itself, so a rule that matches the field must not centre it.
    expect(value('.wide', 'width')).toBe('100%')
    expect(value('.wide', 'justify-content', 'normal')).toBe('normal')
    for (const button of ['button.wide', '.pill.wide']) expect(value(button, 'justify-content')).toBe('center')
  })

  it('lets a lock box narrower than its longest word shrink, not overflow the side panel', () => {
    // A holder with no separators in its name (an agent's session id is a UUID) is one unbreakable word, and so is a
    // row of buttons under `white-space:nowrap` pills. An `auto` track takes its min-content from them and pushes the
    // box past the column: the name is cut by the panel's edge and the buttons' ends are off the page. A track that
    // may shrink lets the name ellipsize and the buttons wrap.
    expect(value('.tilebox', 'grid-template-columns')).toBe('minmax(0,1fr)')
  })
})
