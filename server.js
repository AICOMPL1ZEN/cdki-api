import { useEffect, useState } from 'react';
import { ArrowUpRight, ShoppingBag, RefreshCw } from 'lucide-react';
import { Header, Footer } from '@/components/Layout.jsx';
import HomePage from '@/components/HomePage.jsx';
import EventsPage from '@/components/EventsPage.jsx';
import { CoffeeTalksPage, ShortsPage } from '@/components/VideoPages.jsx';
import SocialPage from '@/components/SocialPage.jsx';
import LegalPage from '@/components/LegalPage.jsx';
import CookieBanner from '@/components/CookieBanner.jsx';

const SHOP_FALLBACK_URL = 'https://chancen-der-ki.myspreadshop.de/all';
const SHOP_API_URL = 'https://api.chancen-der-ki.de/api/shop/products';

function ShopPage() {
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    useEffect(() => {
        let active = true;
        async function loadShop() {
            setLoading(true);
            setError('');
            try {
                const res = await fetch(SHOP_API_URL);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                if (active) {
                    setItems(Array.isArray(data?.items) ? data.items : []);
                }
            } catch {
                if (active) {
                    setError('Die Produktvorschau konnte gerade nicht geladen werden.');
                }
            } finally {
                if (active) setLoading(false);
            }
        }
        loadShop();
        return () => {
            active = false;
        };
    }, []);

    return (
        <div className="space-y-12">
            <section className="space-y-4">
                <p className="font-mono text-xs uppercase tracking-widest text-primary">
                    Community Merchandise
                </p>
                <div className="flex flex-wrap items-end justify-between gap-4">
                    <div className="space-y-3">
                        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
                            CHANCEN DER KI<sup className="text-sm text-muted-foreground">®</sup> Shop
                        </h1>
                        <p className="max-w-2xl text-base text-muted-foreground">
                            Offizielle Community-Shirts, Hoodies, Tassen und Accessoires. Alle Produkte werden über unseren Partner Spreadshop produziert und versendet.
                        </p>
                    </div>
                    <a
                        href={SHOP_FALLBACK_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                    >
                        Gesamten Spreadshop öffnen
                        <ArrowUpRight className="h-4 w-4" />
                    </a>
                </div>
            </section>

            {loading && (
                <div className="flex items-center gap-3 rounded-lg border border-border bg-card/40 p-8 text-sm text-muted-foreground">
                    <RefreshCw className="h-4 w-4 animate-spin text-primary" />
                    <span>Produkte werden geladen …</span>
                </div>
            )}

            {!loading && items.length > 0 && (
                <section aria-label="Produkte">
                    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                        {items.map((product) => (
                            <article
                                key={product.id}
                                className="group flex flex-col overflow-hidden rounded-lg border border-border bg-card/50 transition-colors hover:border-primary/50"
                            >
                                <a
                                    href={product.productUrl || SHOP_FALLBACK_URL}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="relative aspect-square w-full overflow-hidden bg-muted/30 p-4"
                                >
                                    {product.imageUrl ? (
                                        <img
                                            src={product.imageUrl}
                                            alt={product.title}
                                            loading="lazy"
                                            decoding="async"
                                            className="h-full w-full object-contain transition-transform duration-300 group-hover:scale-105"
                                        />
                                    ) : (
                                        <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                                            <ShoppingBag className="h-10 w-10 opacity-40" />
                                        </div>
                                    )}
                                </a>

                                <div className="flex flex-1 flex-col justify-between gap-4 p-5">
                                    <div className="space-y-2">
                                        <h2 className="line-clamp-2 text-base font-semibold leading-snug text-foreground">
                                            {product.title}
                                        </h2>
                                        {Array.isArray(product.colors) && product.colors.length > 0 && (
                                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5" aria-label="Verfügbare Farben">
                                                {product.colors.map((c, idx) => (
                                                    <span
                                                        key={`${product.id}-color-${idx}`}
                                                        title={c.name}
                                                        style={{ backgroundColor: c.hex }}
                                                        className="inline-block h-3.5 w-3.5 rounded-full border border-white/25"
                                                    />
                                                ))}
                                            </div>
                                        )}
                                        {product.price && (
                                            <p className="font-mono text-sm font-semibold text-primary">
                                                {product.price}
                                                <span className="ml-1.5 font-sans text-xs font-normal text-muted-foreground">
                                                    inkl. MwSt. zzgl. Versand
                                                </span>
                                            </p>
                                        )}
                                    </div>

                                    <a
                                        href={product.productUrl || SHOP_FALLBACK_URL}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-primary hover:text-primary-foreground"
                                    >
                                        Im Spreadshop ansehen
                                        <ArrowUpRight className="h-4 w-4" />
                                    </a>
                                </div>
                            </article>
                        ))}
                    </div>
                </section>
            )}

            {!loading && items.length === 0 && (
                <section className="rounded-lg border border-border bg-card/40 p-8 text-center space-y-4">
                    <ShoppingBag className="mx-auto h-10 w-10 text-primary" />
                    <div className="space-y-1">
                        <h2 className="text-lg font-semibold text-foreground">
                            {error || 'Entdecke unsere Produkte direkt im Spreadshop'}
                        </h2>
                        <p className="mx-auto max-w-md text-sm text-muted-foreground">
                            Alle Shirts, Hoodies, Tassen und Größenvarianten findest Du direkt in unserem offiziellen Spreadshop.
                        </p>
                    </div>
                    <div>
                        <a
                            href={SHOP_FALLBACK_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-2 rounded-md bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                        >
                            Jetzt zum Spreadshop
                            <ArrowUpRight className="h-4 w-4" />
                        </a>
                    </div>
                </section>
            )}

            <p className="text-xs text-muted-foreground">
                Hinweis: Beim Klick auf ein Produkt oder den Shop-Button wirst Du zu unserem externen Partner-Shop bei Spreadshop (sprd.net AG, Leipzig) weitergeleitet.
            </p>
        </div>
    );
}

const PAGES = {
    start: () => <HomePage />,
    events: () => <EventsPage />,
    'coffee-talks': () => <CoffeeTalksPage />,
    shorts: () => <ShortsPage />,
    social: () => <SocialPage />,
    shop: () => <ShopPage />,
    impressum: () => <LegalPage kind="impressum" />,
    datenschutz: () => <LegalPage kind="datenschutz" />,
};

const GLOBAL_CSS = `
.cdk-grid{background-image:linear-gradient(hsl(var(--primary)/0.07) 1px,transparent 1px),linear-gradient(90deg,hsl(var(--primary)/0.07) 1px,transparent 1px);background-size:28px 28px;}
.cdk-glow{background:radial-gradient(60% 50% at 70% 0%,hsl(var(--primary)/0.28),transparent 70%);}
html{scroll-behavior:smooth;}
.dark{--muted-foreground:248 22% 78%;--primary:283 100% 66%;--primary-foreground:248 35% 6%;--ring:283 100% 66%;}
.cdk-cut{clip-path:polygon(16px 0,100% 0,100% calc(100% - 16px),calc(100% - 16px) 100%,0 100%,0 16px);}
.cdk-scan{background-image:repeating-linear-gradient(0deg,hsl(var(--foreground)/0.035) 0 1px,transparent 1px 3px);}
.cdk-band{position:relative;isolation:isolate;}
.cdk-band::before{content:'';position:absolute;inset:0 -100vmax;z-index:-1;background:hsl(var(--primary)/0.06);border-block:1px solid hsl(var(--primary)/0.18);}
.cdk-horizon{position:absolute;left:50%;width:100vw;transform:translateX(-50%);bottom:0;height:260px;perspective:320px;overflow:hidden;pointer-events:none;-webkit-mask-image:linear-gradient(to top,#000 10%,transparent);mask-image:linear-gradient(to top,#000 10%,transparent);}
.cdk-horizon::before{content:'';position:absolute;inset:0 -50%;transform:rotateX(62deg);transform-origin:top;background-image:linear-gradient(hsl(var(--primary)/0.45) 1px,transparent 1px),linear-gradient(90deg,hsl(var(--primary)/0.45) 1px,transparent 1px);background-size:56px 56px;}
.cdk-glowtext{text-shadow:0 0 24px hsl(var(--primary)/0.55);}
.cdk-ghost{-webkit-text-stroke:1px hsl(var(--primary)/0.35);color:transparent;}
`;

function useHashRoute(fallback = 'start') {
    const read = () => {
        const h = window.location.hash.slice(1);
        return PAGES[h] ? h : fallback;
    };
    const [page, setPage] = useState(read);
    useEffect(() => {
        const onHash = () => {
            setPage(read());
            window.scrollTo({ top: 0 });
        };
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
    }, []);
    return page;
}

export default function App() {
    const page = useHashRoute();
    useEffect(() => {
        document.documentElement.lang = 'de';
        document.documentElement.classList.add('dark');
    }, []);
    const Page = PAGES[page];

    return (
        <div className="min-h-screen bg-background text-foreground font-body antialiased">
            <style>{GLOBAL_CSS}</style>
            <div className="cdk-glow pointer-events-none fixed inset-x-0 top-0 h-[520px]" aria-hidden />
            <Header page={page} />
            <main className="relative mx-auto max-w-6xl px-5 py-12 md:py-16">
                <Page key={page} />
            </main>
            <Footer />
            <CookieBanner />
        </div>
    );
}
