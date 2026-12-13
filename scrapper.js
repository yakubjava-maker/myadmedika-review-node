import 'dotenv/config';
import fs from 'fs/promises';
import crypto from 'crypto';
import gplay from 'google-play-scraper';
import pg from 'pg';

const { Pool } = pg;

const PLAYSTORE_ID = 'com.admedika.v2admedika';
const APPSTORE_ID = '6514323072';
const KEYWORDS_IT = [
  'kendala aplikasi',
  'login',
  'otp',
  'registrasi',
  'akun',
  'email',
  'muter',
  'mobile',
  'bugs',
  'bug',
  'pin',
  'popup',
  'password',
];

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

async function ambilRingkasanRating() {
  let androidSummary = { total_ratings: 0, avg_rating: 0 };
  let iosSummary = { total_ratings: 0, avg_rating: 0 };

  try {
    const info = await gplay.app({
      appId: PLAYSTORE_ID,
      lang: 'id',
      country: 'id',
    });
    androidSummary = {
      total_ratings: Number(info?.ratings ?? info?.reviews ?? 0) || 0,
      avg_rating: Number(info?.score ?? 0) || 0,
    };
  } catch (err) {
    console.warn('Gagal mengambil ringkasan rating Play Store:', err.message);
  }

  try {
    const resp = await fetch(`https://itunes.apple.com/id/lookup?id=${APPSTORE_ID}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (resp.ok) {
      const data = await resp.json();
      const app = data?.results?.[0];
      if (app) {
        iosSummary = {
          total_ratings: Number(app.userRatingCount ?? 0) || 0,
          avg_rating: Number(app.averageUserRating ?? 0) || 0,
        };
      }
    }
  } catch (err) {
    console.warn('Gagal mengambil ringkasan rating App Store:', err.message);
  }

  const totalRatings = androidSummary.total_ratings + iosSummary.total_ratings;
  const weightedAvg = totalRatings
    ? ((androidSummary.avg_rating * androidSummary.total_ratings) +
        (iosSummary.avg_rating * iosSummary.total_ratings)) / totalRatings
    : 0;

  return {
    android: androidSummary,
    ios: iosSummary,
    total_ratings: totalRatings,
    avg_rating: Number(weightedAvg.toFixed(2)),
  };
}

async function simpanDanAmbilRatingsSummary(db, ratingsSummary) {
  const entries = [
    {
      platform: 'Android (Play Store)',
      total_ratings: Number(ratingsSummary?.android?.total_ratings) || 0,
      avg_rating: Number(ratingsSummary?.android?.avg_rating) || 0,
    },
    {
      platform: 'iOS (App Store)',
      total_ratings: Number(ratingsSummary?.ios?.total_ratings) || 0,
      avg_rating: Number(ratingsSummary?.ios?.avg_rating) || 0,
    },
  ];

  const upsertSql = `
    INSERT INTO app_rating_summary (platform, total_ratings, avg_rating, updated_at)
    VALUES ($1, $2, $3, NOW())
    ON CONFLICT (platform) DO UPDATE SET
      total_ratings = EXCLUDED.total_ratings,
      avg_rating = EXCLUDED.avg_rating,
      updated_at = NOW();
  `;

  for (const row of entries) {
    await db.query(upsertSql, [row.platform, row.total_ratings, row.avg_rating]);
  }

  const res = await db.query(`
    SELECT platform, total_ratings, avg_rating
    FROM app_rating_summary
  `);

  let android = { total_ratings: 0, avg_rating: 0 };
  let ios = { total_ratings: 0, avg_rating: 0 };

  for (const r of res.rows) {
    const total = Number(r.total_ratings) || 0;
    const avg = Number(r.avg_rating) || 0;
    if (r.platform === 'Android (Play Store)') {
      android = { total_ratings: total, avg_rating: avg };
    } else if (r.platform === 'iOS (App Store)') {
      ios = { total_ratings: total, avg_rating: avg };
    }
  }

  const totalRatings = android.total_ratings + ios.total_ratings;
  const weightedAvg = totalRatings
    ? ((android.avg_rating * android.total_ratings) + (ios.avg_rating * ios.total_ratings)) / totalRatings
    : 0;

  return {
    android,
    ios,
    total_ratings: totalRatings,
    avg_rating: Number(weightedAvg.toFixed(2)),
  };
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

    const rawRatings = await ambilRingkasanRating();
    const ratingsSummary = await simpanDanAmbilRatingsSummary(pool, rawRatings);

    await fs.mkdir('docs', { recursive: true });
    await fs.writeFile(
      'docs/data.json',
      JSON.stringify(
        {
          updated_at: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB',
          total: rows.length,
          ratings_summary: ratingsSummary,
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
