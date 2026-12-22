'use client';

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';

// The "Track record" section is below the fold and pulls in the database client
// and the table library, so it is loaded only when the visitor scrolls near it —
// keeping the first paint of the landing page light.
const LivePerformance = dynamic(() => import('@/components/home/LivePerformance'), { ssr: false });

export default function LazyLivePerformance() {
    const ref = useRef<HTMLDivElement | null>(null);
    const [show, setShow] = useState(false);

    useEffect(() => {
        const el = ref.current;
        if (!el || typeof IntersectionObserver === 'undefined') {
            setShow(true);
            return;
        }
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
                setShow(true);
                observer.disconnect();
            }
        }, { rootMargin: '300px 0px' });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    // Reserve some space so the page doesn't jump when the section appears.
    return (
        <div ref={ref} style={show ? undefined : { minHeight: 260 }}>
            {show ? <LivePerformance /> : null}
        </div>
    );
}
