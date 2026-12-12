import 'dotenv/config';
import fs from 'fs/promises';
import crypto from 'crypto';
import gplay from 'google-play-scraper';
import pg from 'pg';

const { Pool } = pg;

const PLAYSTORE_ID = 'com.admedika.v2admedika';
const APPSTORE_ID = '6514323072';
const KEYWORDS_IT = ['kendala aplikasi', 'login', 'otp', 'registrasi', 'akun', 'email','muter','mobile','bugs','bug'];

function kategorikanUlasan(teks) {
  if (!teks || typeof teks !== 'string') return 'NON IT';
  const lower = teks.toLowerCase();
  const matched = KEYWORDS_IT.some((kw) => {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(lower);
  });
  return matched ? 'IT' : 'NON IT';
}

function buatKey(platform, tanggalIso, pengguna, ulasan) {
  return crypto
    .createHash('sha256')
    .update(`${platform}|${tanggalIso}|${pengguna}|${ulasan}`)
    .digest('hex');
}

async function ambilPlayStore(targetCount = 1200) {
  const hasil = [];
  const platform = 'Android (Play Store)';
  let nextToken = undefined;
  let putaran = 0;

  while (hasil.length < targetCount && putaran < 15) {
    putaran += 1;
    const res = await gplay.reviews({
      appId: PLAYSTORE_ID,
      lang: 'id',
      country: 'id',
      sort: gplay.sort.NEWEST,
      num: 500,
      paginate: true,
      ...(nextToken ? { nextPaginationToken: nextToken } : {}),
    });

    const batch = res.data || [];
    if (batch.length === 0) break;

    for (const item of batch) {
      const tanggal = new Date(item.date || Date.now());
      const pengguna = item.userName || '';
      const ulasan = item.content || '';

      hasil.push({
        review_key: buatKey(platform, tanggal.toISOString(), pengguna, ulasan),
        tanggal: tanggal.toISOString(),
        pengguna,
        rating: Number(item.score) || 0,
        ulasan,
        platform,
        kategori: kategorikanUlasan(ulasan),
      });
    }

    nextToken = res.paginationToken;
    if (!nextToken) break;
  }

  return hasil;
}

function gabungkanUlasanAppStore(judul, isi) {
  const cleanJudul = (judul || '').trim();
  const cleanIsi = (isi || '').trim();
  if (cleanJudul && cleanIsi && cleanJudul.toLowerCase() !== cleanIsi.toLowerCase()) {
    return `${cleanJudul} — ${cleanIsi}`;
  }
  return cleanIsi || cleanJudul;
}

// async function ambilAppStore(maxPage = 10) {
//   const hasil = [];
//   const platform = 'iOS (App Store)';

//   for (let page = 1; page <= maxPage; page++) {
//     const url = `https://itunes.apple.com/id/rss/customerreviews/page=${page}/id=${APPSTORE_ID}/sortBy=mostRecent/json`;
//     try {
//       const resp = await fetch(url, {
//         headers: {
//           'User-Agent': 'Mozilla/5.0 (compatible; MyAdMedikaReviewSync/1.0)',
//           Accept: 'application/json',
//         },
//       });
//       if (!resp.ok) {
//         console.warn(`App Store page ${page} status HTTP: ${resp.status}`);
//         break;
//       }

//       const json = await resp.json();
//       const entries = json?.feed?.entry;
//       if (!Array.isArray(entries)) break;

//       const reviewsOnly = entries.filter((e) => e && typeof e === 'object' && e['im:rating']);
//       if (reviewsOnly.length === 0) break;

//       for (const item of reviewsOnly) {
//         const tanggal = new Date(item.updated?.label || Date.now());
//         const pengguna = item.author?.name?.label || 'Anonim';
//         const ulasan = gabungkanUlasanAppStore(item.title?.label, item.content?.label);
//         const rating = Number(item['im:rating']?.label) || 0;

//         hasil.push({
//           review_key: buatKey(platform, tanggal.toISOString(), pengguna, ulasan),
//           tanggal: tanggal.toISOString(),
//           pengguna,
//           rating,
//           ulasan,
//           platform,
//           kategori: kategorikanUlasan(ulasan),
//         });
//       }
//     } catch (err) {
//       console.warn(`App Store page ${page} error: ${err.message}`);
//       break;
//     }
//   }

//   console.log(`Jumlah ulasan mentah App Store: ${hasil.length}`);
//   return hasil;
// }
async function ambilAppStore(maxPage = 5) {
  const hasil = [];
  const platform = 'iOS (App Store)';

  for (let page = 1; page <= maxPage; page++) {
    const url = `https://itunes.apple.com/id/rss/customerreviews/page=${page}/id=${APPSTORE_ID}/sortBy=mostRecent/json`;
    try {
      const resp = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; MyAdMedikaReviewSync/1.0)',
          Accept: 'application/json',
        },
      });
      if (!resp.ok) {
        console.warn(`App Store page ${page} status HTTP: ${resp.status}`);
        break;
      }

      const json = await resp.json();
      const entries = json?.feed?.entry;
      if (!Array.isArray(entries)) {
        if (page === 1) console.log('App Store: feed.entry kosong atau bukan array.');
        break;
      }

      const reviewsOnly = entries.filter((e) => e && typeof e === 'object' && e['im:rating']);
      if (reviewsOnly.length === 0) {
        if (page === 1) console.log('App Store: tidak ada ulasan baru di RSS feed saat ini.');
        break;
      }

      for (const item of reviewsOnly) {
        const tanggal = new Date(item.updated?.label || Date.now());
        const pengguna = item.author?.name?.label || 'Anonim';
        const ulasan = gabungkanUlasanAppStore(item.title?.label, item.content?.label);
        const rating = Number(item['im:rating']?.label) || 0;

        hasil.push({
          review_key: buatKey(platform, tanggal.toISOString(), pengguna, ulasan),
          tanggal: tanggal.toISOString(),
          pengguna,
          rating,
          ulasan,
          platform,
          kategori: kategorikanUlasan(ulasan),
        });
      }
    } catch (err) {
      console.warn(`App Store page ${page} error: ${err.message}`);
      break;
    }
  }

  console.log(`Jumlah ulasan mentah App Store: ${hasil.length}`);
  return hasil;
}

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL?.includes('localhost')
      ? false
      : { rejectUnauthorized: false },
  });

  try {
    console.log('Mengambil ulasan Play Store & App Store...');
    const [gpData, asData] = await Promise.all([ambilPlayStore(1200), ambilAppStore()]);
    console.log(`Terambil -> Play Store: ${gpData.length}, App Store: ${asData.length}`);
    const allReviews = [...gpData, ...asData];

    const insertSql = `
      INSERT INTO app_reviews (review_key, tanggal, pengguna, rating, ulasan, platform, kategori)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (review_key) DO NOTHING
    `;

    for (const r of allReviews) {
      await pool.query(insertSql, [
        r.review_key,
        r.tanggal,
        r.pengguna,
        r.rating,
        r.ulasan,
        r.platform,
        r.kategori,
      ]);
    }

    const { rows } = await pool.query(`
      SELECT
        to_char(tanggal AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') AS tanggal_wib,
        to_char(tanggal AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD') AS tanggal_hari,
        pengguna,
        rating,
        ulasan,
        platform,
        kategori
      FROM app_reviews
      ORDER BY tanggal DESC
      LIMIT 5000
    `);

    await fs.mkdir('docs', { recursive: true });
    await fs.writeFile(
      'docs/data.json',
      JSON.stringify(
        {
          updated_at: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB',
          total: rows.length,
          rows,
        },
        null,
        2
      )
    );

    console.log(`Selesai. Total baris di dashboard: ${rows.length}`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});