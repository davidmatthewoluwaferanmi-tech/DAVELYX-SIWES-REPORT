(function () {
  // Every element lookup is optional: a missing element must never stop the rest of the page scripts.
  const yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  // Keep the marketplace entry points visible even if the cached homepage markup predates the marketplace launch.
  const nav = document.querySelector('.site-header .nav');
  const navLinks = nav && nav.querySelector('.nav-links');
  if (navLinks) {
    if (!navLinks.querySelector('a[href="marketplace.html"]')) {
      const link = document.createElement('a'); link.href = 'marketplace.html'; link.textContent = 'Marketplace'; navLinks.appendChild(link);
    }
    if (!nav.querySelector('a[href="sell.html"]')) {
      const sellLink = document.createElement('a'); sellLink.href = 'sell.html'; sellLink.textContent = '+ Sell';
      sellLink.style.cssText = 'background:#ff6a00;color:white;padding:8px 16px;border-radius:20px;font-weight:800';
      nav.appendChild(sellLink);
    }
    if (!nav.querySelector('a[href="chat.html"]')) {
      const messagesLink = document.createElement('a');
      messagesLink.href = 'chat.html';
      messagesLink.className = 'header-btn';
      messagesLink.innerHTML = '💬 <span>Messages</span> <span class="unread-badge" hidden></span>';
      const badge = messagesLink.querySelector('.unread-badge');
      const sellLink = nav.querySelector('a[href="sell.html"]');
      if (sellLink) nav.insertBefore(messagesLink, sellLink);
      else nav.appendChild(messagesLink);

      import('./supabase.js').then(async ({ supabase }) => {
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) return;
        // chat_messages has no recipient column: unread = not sent by me, visible to me via RLS, not yet read.
        const { count, error } = await supabase.from('chat_messages')
          .select('id', { count: 'exact', head: true })
          .eq('is_read', false)
          .neq('sender_id', user.id);
        if (error) throw error;
        if (count > 0) {
          badge.textContent = count > 99 ? '99+' : String(count);
          badge.hidden = false;
        }
      }).catch((error) => {
        badge.hidden = true;
        console.warn('Unread message count unavailable:', (error && error.message) || error);
      });
    }
  }

  const heroActions = document.querySelector('.hero-actions');
  if (heroActions && !heroActions.querySelector('a[href="marketplace.html"]')) {
    const browse = document.createElement('a'); browse.className = 'btn btn-gold'; browse.href = 'marketplace.html'; browse.textContent = 'Browse Marketplace (Buy Anything)';
    const sell = document.createElement('a'); sell.className = 'btn btn-outline'; sell.href = 'sell.html'; sell.textContent = 'Sell Anything - Free';
    heroActions.append(browse, sell);
  }

  // Live chat (Tawk.to). Load once even if another script on the page also requests it.
  window.Tawk_API = window.Tawk_API || {};
  window.Tawk_API.customStyle = { visibility: { desktop: { position: 'bl', xOffset: '20px', yOffset: '20px' }, mobile: { position: 'bl', xOffset: '12px', yOffset: '12px' } } };
  if (!document.querySelector('script[src^="https://embed.tawk.to/"]')) {
    window.Tawk_LoadStart = new Date();
    const tawkScript = document.createElement('script'); tawkScript.async = true;
    tawkScript.src = 'https://embed.tawk.to/6afbb430c812c53cc041b184/1k7jjfo2t'; tawkScript.charset = 'UTF-8'; tawkScript.setAttribute('crossorigin', '*');
    document.head.appendChild(tawkScript);
  }

  if (!document.querySelector('script[data-goatcounter]')) {
    const goatCounter = document.createElement('script'); goatCounter.dataset.goatcounter = 'https://davelyx.goatcounter.com/count'; goatCounter.async = true; goatCounter.src = 'https://gc.zgo.at/count.js';
    document.body.appendChild(goatCounter);
  }
})();
