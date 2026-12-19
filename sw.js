// Service Worker של "רכב ענפי".
// בשלב הזה הוא רק מאפשר התקנה למסך הבית. הוא לא שומר עותקים של האפליקציה,
// כדי שכל עדכון באתר יגיע מיד למשתמשים. טיפול בהתראות (Push) יתווסף בשלב הבא.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
