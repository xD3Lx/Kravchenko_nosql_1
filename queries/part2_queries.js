// queries/part2_queries.js
// Частина 2. Запити до колекції tracks.
// Запуск: mongosh "$MONGODB_URI" --file queries/part2_queries.js

db = db.getSiblingDB("spotify");


// ======================================================
// Завдання 1. Треки для вечірки
// danceability > 0.7, energy > 0.7, тривалість 3–5 хв (180000–300000 мс)
// ======================================================
const partyFilter = {
  "audio_features.danceability": { $gt: 0.7 },
  "audio_features.energy": { $gt: 0.7 },
  duration_ms: { $gte: 180000, $lte: 300000 }
};

const partyTracks = db.tracks
  .find(partyFilter, {
    _id: 0,
    track_name: 1,
    track_genre: 1,
    artists: 1,
    duration_ms: 1,
    "audio_features.danceability": 1,
    "audio_features.energy": 1,
    popularity: 1
  })
  .sort({ popularity: -1 })
  .limit(5)
  .toArray();

print("Завдання 1. Треки для вечірки");
print("Знайдено треків: " + db.tracks.countDocuments(partyFilter));
print("Топ-5 за популярністю:");
// Розгортаємо вкладені поля й масив виконавців, щоб таблиця була пласкою
console.table(partyTracks.map(t => ({
  track_name: t.track_name,
  artists: t.artists.join(", "),
  duration_min: +(t.duration_ms / 60000).toFixed(2),
  danceability: t.audio_features.danceability,
  energy: t.audio_features.energy,
  popularity: t.popularity
})));


// ======================================================
// Завдання 2. Виконавці, у яких усі треки популярні
// Популярний артист: щонайменше 3 треки і мінімальна popularity >= 60
// (popularity у датасеті має шкалу 0–100, тому «60%» = 60).
// Топ-20 за середньою популярністю.
// ======================================================
const popularArtists = db.tracks.aggregate([
  // Кожен виконавець треку — окремий документ
  { $unwind: "$artists" },

  // Один трек може повторюватися в датасеті з різними жанрами
  // (той самий track_id) — рахуємо його для артиста один раз
  {
    $group: {
      _id: { artist: "$artists", track_id: "$track_id" },
      popularity: { $first: "$popularity" }
    }
  },

  // Статистика по артисту
  {
    $group: {
      _id: "$_id.artist",
      tracks_count: { $sum: 1 },
      min_popularity: { $min: "$popularity" },
      avg_popularity: { $avg: "$popularity" }
    }
  },

  // Умова «популярного» артиста
  { $match: { tracks_count: { $gte: 3 }, min_popularity: { $gte: 60 } } },

  // Топ-20: спершу за середньою, потім за мінімальною популярністю
  { $sort: { avg_popularity: -1, min_popularity: -1, tracks_count: -1 } },
  { $limit: 20 },

  {
    $project: {
      _id: 0,
      artist: "$_id",
      tracks_count: 1,
      min_popularity: { $round: ["$min_popularity", 1] },
      avg_popularity: { $round: ["$avg_popularity", 1] }
    }
  }
]).toArray();

print("\nЗавдання 2. Виконавці, у яких усі треки популярні (топ-20)");
console.table(popularArtists);


// ======================================================
// Завдання 3. Треки з незвично високим темпом для свого жанру
// Поріг жанру: avg_tempo + 2 * stdDev (через $avg і $stdDevPop).
// Викид: tempo треку > поріг.
// ======================================================
const tempoOutliers = db.tracks.aggregate([
  // Статистика темпу по жанру + список треків жанру
  {
    $group: {
      _id: "$track_genre",
      avg_tempo: { $avg: "$audio_features.tempo" },
      std_tempo: { $stdDevPop: "$audio_features.tempo" },
      tracks: {
        $push: {
          _id: "$_id",
          track_name: "$track_name",
          popularity: "$popularity",
          artists: "$artists",
          audio_features: { tempo: "$audio_features.tempo" }
        }
      }
    }
  },

  // Поріг для нетипових треків
  {
    $addFields: {
      outlier_threshold: { $add: ["$avg_tempo", { $multiply: [2, "$std_tempo"] }] }
    }
  },

  // Залишаємо лише треки, темп яких перевищує поріг
  {
    $project: {
      _id: 0,
      avg_tempo: { $round: ["$avg_tempo", 1] },
      genre: "$_id",
      outlier_threshold: { $round: ["$outlier_threshold", 1] },
      outlier_tracks: {
        $sortArray: {
          input: {
            $filter: {
              input: "$tracks",
              as: "t",
              cond: { $gt: ["$$t.audio_features.tempo", "$outlier_threshold"] }
            }
          },
          sortBy: { "audio_features.tempo": -1 }
        }
      }
    }
  },

  // Жанри без викидів не показуємо
  { $match: { "outlier_tracks.0": { $exists: true } } },
  { $sort: { genre: 1 } }
]).toArray();

print("\nЗавдання 3. Треки з незвично високим темпом для жанру");
print("Жанрів із викидами: " + tempoOutliers.length);

// Зведена таблиця по жанрах
console.table(tempoOutliers.map(g => ({
  genre: g.genre,
  avg_tempo: g.avg_tempo,
  outlier_threshold: g.outlier_threshold,
  outliers_count: g.outlier_tracks.length
})));

// Приклад повного документа для першого жанру
print("Приклад результату для жанру \"" + tempoOutliers[0].genre + "\":");
printjson(tempoOutliers[0]);


// ======================================================
// Завдання 4. Треки для фонової роботи
// Тихі (loudness < -10), мало мовлення (speechiness < 0.1),
// переважно інструментальні (instrumentalness > 0.5), без explicit.
// ======================================================
const workFilter = {
  "audio_features.loudness": { $lt: -10 },
  "audio_features.speechiness": { $lt: 0.1 },
  "audio_features.instrumentalness": { $gt: 0.5 },
  explicit: false
};

// Один трек (track_id) може бути в датасеті кілька разів з різними жанрами —
// групуємо такі дублікати в один рядок, а жанри збираємо в масив
const workTracksPipeline = [
  { $match: workFilter },
  {
    $group: {
      _id: "$track_id",
      track_name: { $first: "$track_name" },
      artists: { $first: "$artists" },
      popularity: { $first: "$popularity" },
      genres: { $addToSet: "$track_genre" },
      loudness: { $first: "$audio_features.loudness" },
      speechiness: { $first: "$audio_features.speechiness" },
      instrumentalness: { $first: "$audio_features.instrumentalness" }
    }
  }
];

const workTracksCount = db.tracks
  .aggregate([...workTracksPipeline, { $count: "n" }])
  .toArray()[0]?.n ?? 0;

const workTracks = db.tracks.aggregate([
  ...workTracksPipeline,
  { $sort: { popularity: -1, _id: 1 } },
  { $limit: 10 }
]).toArray();

print("\nЗавдання 4. Треки для фонової роботи");
print("Знайдено записів: " + db.tracks.countDocuments(workFilter) +
      ", унікальних треків: " + workTracksCount);
print("Топ-10 за популярністю:");
console.table(workTracks.map(t => ({
  track_name: t.track_name,
  artists: t.artists.join(", "),
  genres: t.genres.sort().join(", "),
  loudness: t.loudness,
  speechiness: t.speechiness,
  instrumentalness: t.instrumentalness,
  popularity: t.popularity
})));
