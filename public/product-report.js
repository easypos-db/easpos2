(() => {
  const dateInIstanbul = (date = new Date()) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
  const shiftDate = (value, days) => {
    const [year, month, day] = value.split('-').map(Number);
    return dateInIstanbul(new Date(Date.UTC(year, month - 1, day + days, 12)));
  };
  const initialFrom = dateInIstanbul();
  const state = { from: initialFrom, to: initialFrom, brand: 'all', platform: 'all', search: '', sort: 'revenue', tab: 'products', category: '' };
  let data = null;
  let requestId = 0;
  let deps = null;

  function options(value, rows) {
    return rows.map(([key, label]) => `<option value="${key}" ${value === key ? 'selected' : ''}>${label}</option>`).join('');
  }
  function filteredProducts() {
    const term = state.search.trim().toLocaleLowerCase('tr-TR');
    return (data?.products || []).filter(row =>
      (state.brand === 'all' || row.brand === state.brand) &&
      (state.platform === 'all' || row.platform === state.platform) &&
      (!term || `${row.name} ${row.category} ${row.platform} ${row.brand}`.toLocaleLowerCase('tr-TR').includes(term))
    ).sort((a, b) => state.sort === 'quantity' ? b.quantity - a.quantity || b.revenue - a.revenue : b.revenue - a.revenue || b.quantity - a.quantity);
  }
  function filteredCategories(rows) {
    const term = state.search.trim().toLocaleLowerCase('tr-TR');
    return rows.filter(row => !term || String(row.name).toLocaleLowerCase('tr-TR').includes(term));
  }
  const brandName = value => value === 'mac' ? 'Easy Macaroni' : value === 'wingy' ? 'Easy Wingy' : 'Tüm markalar';
  function productTable(rows) {
    const cols = ['Ürün Adı', 'Marka', 'Platform', 'Miktar', 'Kategori', 'Birim Fiyatı (₺)', 'İkram (₺)', 'Birim Maliyet (₺)', 'Maliyet (₺)', 'Toplam Tutar (₺)', 'Satış Payı (%)'];
    const body = rows.map(row => `<tr><td>${deps.esc(row.name)}${row.missingRecipe ? '<br><small>Reçete maliyeti tanımlı değil</small>' : ''}</td><td>${brandName(row.brand)}</td><td>${deps.esc(row.platform)}</td><td>${row.quantity}</td><td>${deps.esc(row.category)}</td><td>${deps.money(row.unitPrice)}</td><td>${deps.money(row.comp)}</td><td>${row.missingRecipe ? '—' : deps.money(row.costUnit)}</td><td>${row.missingRecipe ? '—' : deps.money(row.cost)}</td><td>${deps.money(row.revenue)}</td><td>%${row.share.toFixed(2)}</td></tr>`).join('');
    return `<div class="tablewrap"><table><thead><tr>${cols.map(col => `<th>${col}</th>`).join('')}</tr></thead><tbody>${body || `<tr><td colspan="${cols.length}">Bu aralıkta tamamlanmış ürün satışı yok.</td></tr>`}</tbody></table></div>`;
  }
  function categoryTable(rows) {
    const revenue = rows.reduce((total, row) => total + row.revenue, 0);
    const quantity = rows.reduce((total, row) => total + row.quantity, 0);
    const discount = rows.reduce((total, row) => total + row.discount, 0);
    const body = rows.map(row => `<tr><td><button type="button" data-product-category="${deps.esc(row.name)}">${deps.esc(row.name)}</button></td><td>${row.quantity}</td><td>${deps.money(row.discount)}</td><td>${deps.money(row.revenue)}</td><td>%${row.share.toFixed(2)}</td></tr>`).join('');
    return `<div class="tablewrap"><table><thead><tr><th>Kategori</th><th>Miktar</th><th>İndirim (₺)</th><th>Toplam Tutar (₺)</th><th>Oran (%)</th></tr></thead><tbody>${body || '<tr><td colspan="5">Bu aralıkta satış yok.</td></tr>'}<tr><th>TOPLAM</th><th>${quantity}</th><th>${deps.money(discount)}</th><th>${deps.money(revenue)}</th><th>%${revenue ? '100,00' : '0,00'}</th></tr></tbody></table></div>`;
  }
  function exportRows() {
    const products = filteredProducts();
    if (state.tab === 'categories' && !state.category) return [
      ['Kategori', 'Miktar', 'İndirim (₺)', 'Toplam Tutar (₺)', 'Oran (%)'],
      ...filteredCategories(data?.categories || []).map(row => [row.name, row.quantity, row.discount.toFixed(2), row.revenue.toFixed(2), row.share.toFixed(2)]),
    ];
    return [['Ürün Adı', 'Marka', 'Platform', 'Miktar', 'Kategori', 'Birim Fiyatı (₺)', 'İkram (₺)', 'Birim Maliyet (₺)', 'Maliyet (₺)', 'Toplam Tutar (₺)', 'Satış Payı (%)'], ...products.map(row => [row.name, brandName(row.brand), row.platform, row.quantity, row.category, row.unitPrice.toFixed(2), row.comp.toFixed(2), row.missingRecipe ? '' : row.costUnit.toFixed(2), row.missingRecipe ? '' : row.cost.toFixed(2), row.revenue.toFixed(2), row.share.toFixed(2)])];
  }
  function download() {
    const csv = '\uFEFF' + exportRows().map(row => row.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `easy-urun-satis-${state.from}-${state.to}.csv`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function printReport(format = 'a4') {
    const productRows = filteredProducts();
    const rows = format === 'thermal'
      ? [['Ürün', 'Adet', 'Tutar (₺)'], ...productRows.map(row => [row.name, row.quantity, row.revenue.toFixed(2)])]
      : exportRows();
    const popup = window.open('', '_blank', 'width=1100,height=760');
    if (!popup) return;
    const safe = value => deps.esc(value);
    const thermal = format === 'thermal';
    popup.document.write(`<!doctype html><html lang="tr"><meta charset="utf-8"><title>Ürün Satış Raporu</title><style>body{font:12px Arial,sans-serif;color:#182a28;margin:18mm}h1{font-size:20px}p{color:#596d66}table{width:100%;border-collapse:collapse}th,td{padding:8px 6px;border-bottom:1px solid #dce5df;text-align:left}th{background:#f2f5f2}@page{size:${thermal ? '80mm auto' : 'A4'};margin:${thermal ? '3mm' : '12mm'}}@media print{body{margin:0;${thermal ? 'width:74mm;font-size:10px' : ''}}${thermal ? 'h1{font-size:14px}td,th{padding:4px 2px;font-size:9px}td:first-child{overflow-wrap:anywhere}' : ''}}</style><h1>Ürün Satış Raporu</h1><p>${state.from} – ${state.to} · ${brandName(state.brand)} · ${state.platform === 'all' ? 'Tüm platformlar' : safe(state.platform)}</p><table><thead><tr>${rows[0].map(cell => `<th>${safe(cell)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map(row => `<tr>${row.map(cell => `<td>${safe(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>${thermal ? `<p>Toplam: ${deps.money(productRows.reduce((sum,row)=>sum+row.revenue,0))}</p>` : ''}</html>`);
    popup.document.close(); popup.focus(); popup.print();
  }
  async function load() {
    if (!deps) return;
    const id = ++requestId;
    const params = new URLSearchParams({ from: state.from, to: state.to, brand: state.brand, platform: state.platform });
    const app = document.getElementById('app');
    app.innerHTML = '<div class="empty">Ürün satış raporu yükleniyor…</div>';
    try {
      const result = await deps.api(`reports/products?${params}`);
      if (id !== requestId) return;
      data = result;
      render();
    } catch (error) {
      if (id !== requestId) return;
      app.innerHTML = `<div class="error-box">${deps.esc(error.message || 'Ürün raporu yüklenemedi.')}</div><button type="button" data-product-retry>Yeniden dene</button>`;
    }
  }
  function render() {
    const app = document.getElementById('app');
    const productRows = filteredProducts();
    const categories = filteredCategories(data?.categories || []);
    const categoryProducts = state.category ? productRows.filter(row => row.category === state.category) : productRows;
    const datePresets = `<div class="report-presets" role="group" aria-label="Hızlı tarih aralığı"><button type="button" data-product-date="today">Bugün</button><button type="button" data-product-date="yesterday">Dün</button><button type="button" data-product-date="week">Bu Hafta</button><button type="button" data-product-date="month">Bu Ay</button></div>`;
    const tabs = [['products', 'Ürün Bazında'], ['categories', 'Kategori Bazında'], ['recipes', 'Reçeteli Ürün Bazında']].map(([key, label]) => `<button type="button" class="${state.tab === key ? 'selected' : ''}" data-product-tab="${key}">${label}</button>`).join('');
    let body = '';
    if (state.tab === 'categories' && !state.category) body = categoryTable(categories);
    else {
      const rows = state.tab === 'recipes' ? categoryProducts.filter(row => !row.missingRecipe) : categoryProducts;
      body = `${state.category ? `<p><button type="button" data-product-category-back>← Tüm kategoriler</button> <strong>${deps.esc(state.category)}</strong> ürünleri</p>` : ''}${state.tab === 'recipes' ? '<p class="fine">Birim ve toplam maliyetler Reçete & Tüketim verisinden hesaplanır. Eksik reçeteler diğer ürün görünümünde ayrıca işaretlenir.</p>' : ''}${productTable(rows)}<div class="fine">${rows.length} ürün/fiyat/platform satırı · ${data?.orderCount || 0} kapanmış sipariş</div>`;
    }
    const productSubtotal = productRows.reduce((sum, row) => sum + row.revenue, 0);
    app.innerHTML = `<div class="heading"><div><h2>Raporlar.</h2><div class="sub">Kapanmış, iptal edilmemiş sipariş kalemleri · ${state.from} – ${state.to}</div></div><div class="toolbar"><button type="button" data-product-download>İndir ↓</button><button type="button" data-product-print="a4">A4 yazdır ⎙</button><button type="button" data-product-print="thermal">Termal yazdır ⎙</button></div></div><div class="tabs report-tabs"><button type="button" data-product-cash>Kasa Özeti</button><button type="button" class="selected">Ürün Satış Raporu</button></div><form id="productReportFilter" class="toolbar report-toolbar"><label>Başlangıç<input type="date" name="from" value="${state.from}" required></label><label>Bitiş<input type="date" name="to" value="${state.to}" required></label><select name="brand" aria-label="Marka filtresi">${options(state.brand, [['all','Tüm markalar'],['wingy','Easy Wingy'],['mac','Easy Macaroni']])}</select><select name="platform" aria-label="Platform filtresi">${options(state.platform, [['all','Tüm platformlar'],['Restoran','Restoran'],['Trendyol','Trendyol'],['Yemeksepeti','Yemeksepeti'],['Getir','Getir']])}</select><input name="search" type="search" placeholder="Ürün adına göre ara…" value="${deps.esc(state.search)}"><select name="sort" aria-label="Sıralama">${options(state.sort, [['revenue','Toplam tutara göre sırala'],['quantity','Miktara göre sırala']])}</select><button class="primary">Filtrele</button>${datePresets}</form><div class="stats">${[['Net ürün satışı', deps.money(productSubtotal)], ['Satılan adet', productRows.reduce((sum,row)=>sum+row.quantity,0)], ['Maliyet', deps.money(productRows.reduce((sum,row)=>sum+(row.missingRecipe?0:row.cost),0))], ['Brüt kâr katkısı', deps.money(productRows.reduce((sum,row)=>sum+(row.missingRecipe?0:row.profit),0))]].map(([label,value])=>`<div class="stat"><label>${label}</label><strong>${value}</strong></div>`).join('')}</div><section class="section"><div class="tabs report-tabs">${tabs}</div>${body}</section>`;
    const form = document.getElementById('productReportFilter');
    form.onsubmit = event => {
      event.preventDefault(); const values = new FormData(form);
      state.from = String(values.get('from')); state.to = String(values.get('to')); state.brand = String(values.get('brand')); state.platform = String(values.get('platform')); state.search = String(values.get('search') || ''); state.sort = String(values.get('sort')); state.category = ''; load();
    };
    form.elements.search.oninput = event => { state.search = event.target.value; render(); const input = document.querySelector('#productReportFilter [name="search"]'); input?.focus(); input?.setSelectionRange(state.search.length, state.search.length); };
    form.elements.brand.onchange = () => { state.brand = form.elements.brand.value; state.category = ''; load(); };
    form.elements.platform.onchange = () => { state.platform = form.elements.platform.value; state.category = ''; load(); };
    form.elements.sort.onchange = () => { state.sort = form.elements.sort.value; render(); };
    app.querySelector('[data-product-cash]').onclick = () => deps.onCash();
    app.querySelector('[data-product-download]').onclick = download;
    app.querySelectorAll('[data-product-print]').forEach(button => button.onclick = () => printReport(button.dataset.productPrint));
    app.querySelectorAll('[data-product-tab]').forEach(button => button.onclick = () => { state.tab = button.dataset.productTab; state.category = ''; render(); });
    app.querySelector('[data-product-category-back]')?.addEventListener('click', () => { state.category = ''; render(); });
    app.querySelectorAll('[data-product-category]').forEach(button => button.onclick = () => { state.category = button.dataset.productCategory; state.tab = 'products'; render(); });
    app.querySelectorAll('[data-product-date]').forEach(button => button.onclick = () => {
      const today = dateInIstanbul();
      if (button.dataset.productDate === 'today') state.from = today;
      else if (button.dataset.productDate === 'yesterday') state.from = shiftDate(today, -1);
      else if (button.dataset.productDate === 'week') { const weekday = (new Date(`${today}T12:00:00+03:00`).getUTCDay() + 6) % 7; state.from = shiftDate(today, -weekday); }
      else state.from = `${today.slice(0, 7)}-01`;
      state.to = button.dataset.productDate === 'yesterday' ? state.from : today;
      state.category = ''; load();
    });
    app.querySelector('[data-product-retry]')?.addEventListener('click', load);
  }
  window.EasyProductReports = { render(input) { deps = input; if (!data) { state.from = state.from || initialFrom; state.to = state.to || state.from; load(); } else render(); } };
})();
