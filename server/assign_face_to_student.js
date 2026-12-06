/**
 * assign_face_to_student.js
 *
 * Assigns each of the 8 student portrait photos to 8 different demo students
 * so the face recognition feature can be tested end-to-end.
 *
 * Photo → Student mapping (USNs are fixed by the seed script):
 *   student_1.jpg  →  1MS22CS001  (Aarav Rao)
 *   student_2.jpg  →  1MS26CS5002 (Aditi Rao)
 *   student_3.jpg  →  1MS26CS5003 (Ananya Rao)
 *   student_4.jpg  →  1MS26CS5004 (Arjun Rao)
 *   student_5.jpg  →  1MS26CS5005 (Diya Rao)
 *   student_6.jpg  →  1MS26CS5006 (Ishaan Rao)
 *   student_7.jpg  →  1MS26CS5007 (Kavya Rao)
 *   student_8.jpg  →  1MS26CS5008 (Meera Rao)
 *
 * Run from the /server directory:
 *   node assign_face_to_student.js
 */

require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const mongoose = require('mongoose');
const User = require('./models/User');

// Map: USN → photo path (served from client/public)
const ASSIGNMENTS = [
  { usn: '1MS22CS001',  photo: '/uploads/students/student_1.jpg' },
  { usn: '1MS26CS5002', photo: '/uploads/students/student_2.jpg' },
  { usn: '1MS26CS5003', photo: '/uploads/students/student_3.jpg' },
  { usn: '1MS26CS5004', photo: '/uploads/students/student_4.jpg' },
  { usn: '1MS26CS5005', photo: '/uploads/students/student_5.jpg' },
  { usn: '1MS26CS5006', photo: '/uploads/students/student_6.jpg' },
  { usn: '1MS26CS5007', photo: '/uploads/students/student_7.jpg' },
  { usn: '1MS26CS5008', photo: '/uploads/students/student_8.jpg' },
];

async function assignPhoto({ usn, photo }) {
  const student = await User.findOne({ usn, role: 'student' }).lean();
  if (!student) {
    console.warn(`  ⚠️  USN "${usn}" not found — skipping.`);
    return null;
  }

  await User.findByIdAndUpdate(student._id, {
    $set: {
      profileImage: photo,
      faceRegistered: true,
      faceppToken: '',       // cleared → auto-detected by Face++ on next attendance run
      faceDescriptor: [],
      faceRegisteredAt: new Date(),
      lastConfidenceScore: 98,
      photoUpdateRequired: false
    }
  });

  return student;
}

async function main() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) {
    console.error('❌  MONGODB_URI is not set in .env');
    process.exit(1);
  }

  console.log('🔗  Connecting to MongoDB...');
  await mongoose.connect(uri, { dbName: 'metricsedu' });
  console.log('✅  Connected.\n');

  console.log('📸  Assigning face photos to students...\n');
  console.log(
    `${'#'.padEnd(3)} ${'Photo'.padEnd(20)} ${'USN'.padEnd(14)} ${'Name'.padEnd(20)} Status`
  );
  console.log('─'.repeat(72));

  let successCount = 0;
  for (let i = 0; i < ASSIGNMENTS.length; i++) {
    const { usn, photo } = ASSIGNMENTS[i];
    const photoLabel = photo.split('/').pop();
    const student = await assignPhoto({ usn, photo });

    if (student) {
      console.log(
        `${String(i + 1).padEnd(3)} ${photoLabel.padEnd(20)} ${usn.padEnd(14)} ${student.name.padEnd(20)} ✅ assigned`
      );
      successCount++;
    } else {
      console.log(
        `${String(i + 1).padEnd(3)} ${photoLabel.padEnd(20)} ${usn.padEnd(14)} ${'(not found)'.padEnd(20)} ⚠️  skipped`
      );
    }
  }

  console.log('─'.repeat(72));
  console.log(`\n🎯  Done — ${successCount} / ${ASSIGNMENTS.length} students updated.`);
  console.log('\n   These students now have face photos registered.');
  console.log('   On the next attendance session, Face++ will:');
  console.log('     1. Detect faces in the uploaded classroom photo');
  console.log('     2. Auto-detect each student_N.jpg and get its face_token');
  console.log('     3. Run 1:N search and mark matched students as Present\n');

  await mongoose.disconnect();
  console.log('🔌  Disconnected from MongoDB.');
}

main().catch(err => {
  console.error('❌  Script failed:', err.message);
  process.exit(1);
});
