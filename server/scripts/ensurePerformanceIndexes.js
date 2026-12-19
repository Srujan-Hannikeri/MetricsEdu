require('dotenv').config();
const mongoose = require('mongoose');

// Create the dashboard indexes without dropping or rebuilding existing indexes.
async function main() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) throw new Error('MONGODB_URI is required.');
  await mongoose.connect(uri, { dbName: 'metricsedu', autoIndex: false, autoCreate: false });
  const indexes = [
    ['learningposts', { adminId: 1, institutionType: 1, createdAt: -1 }],
    ['attendancesessions', { 'records.student': 1, sessionDate: -1 }],
    ['onlineclasses', { 'participants.student': 1, status: 1, attendanceSessionId: 1 }]
  ];
  try {
    for (const [collection, keys] of indexes) {
      await mongoose.connection.collection(collection).createIndex(keys);
      console.log('Index ready:', collection, JSON.stringify(keys));
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(error => {
  console.error('Index creation failed:', error.message);
  process.exitCode = 1;
});
