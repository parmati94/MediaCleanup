/**
 * Custom tooltips: x-tip="expression" on any element.
 *
 * One shared tooltip element lives on <body>, so tooltips inside scrolling
 * panels (the drawers) are never clipped. Opens on hover and keyboard focus;
 * on touch screens a tap toggles it and tapping anywhere else closes it.
 * The expression is reactive, so a tip can show live values.
 */
let tip = null;
let owner = null;

function element() {
    if (!tip) {
        tip = document.createElement('div');
        tip.className = 'tip';
        tip.setAttribute('role', 'tooltip');
        tip.id = 'app-tooltip';
        document.body.appendChild(tip);
    }
    return tip;
}

function place(el) {
    const t = element();
    const r = el.getBoundingClientRect();
    const gap = 8;
    const w = t.offsetWidth;
    const h = t.offsetHeight;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
    const above = r.top - h - gap >= 8;
    t.style.left = `${left}px`;
    t.style.top = `${above ? r.top - h - gap : r.bottom + gap}px`;
    t.dataset.side = above ? 'top' : 'bottom';
    // Arrow follows the trigger even when the box is pushed in from the edge.
    t.style.setProperty('--arrow-x', `${Math.min(Math.max(12, r.left + r.width / 2 - left), w - 12)}px`);
}

function show(el, text) {
    if (!text) return;
    const t = element();
    owner = el;
    t.textContent = text;
    t.classList.add('tip-open');
    el.setAttribute('aria-describedby', t.id);
    place(el);
}

function hide(el) {
    if (el && owner !== el) return;
    if (tip) tip.classList.remove('tip-open');
    if (owner) owner.removeAttribute('aria-describedby');
    owner = null;
}

export default function tooltip(Alpine) {
    document.addEventListener('scroll', () => hide(), true);
    window.addEventListener('resize', () => hide());
    document.addEventListener('pointerdown', (e) => {
        if (owner && !owner.contains(e.target)) hide();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });

    Alpine.directive('tip', (el, { expression }, { evaluateLater, effect, cleanup }) => {
        const read = evaluateLater(expression);
        let text = '';
        effect(() => read((value) => {
            text = value == null ? '' : String(value);
            if (owner === el) { tip.textContent = text; place(el); }
        }));

        let touched = false;
        const enter = () => { if (!touched) show(el, text); };
        const leave = () => { if (!touched) hide(el); };
        const touch = (e) => {
            if (e.pointerType === 'mouse') return;
            touched = true;
            e.preventDefault();
            owner === el ? hide(el) : show(el, text);
            setTimeout(() => { touched = false; }, 600);
        };
        el.addEventListener('mouseenter', enter);
        el.addEventListener('mouseleave', leave);
        el.addEventListener('focus', enter);
        el.addEventListener('blur', leave);
        el.addEventListener('pointerup', touch);
        cleanup(() => {
            hide(el);
            el.removeEventListener('mouseenter', enter);
            el.removeEventListener('mouseleave', leave);
            el.removeEventListener('focus', enter);
            el.removeEventListener('blur', leave);
            el.removeEventListener('pointerup', touch);
        });
    });
}
