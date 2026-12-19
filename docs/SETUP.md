# מדריך הקמה – חיבור האפליקציה ל-Supabase

ההקמה נעשית פעם אחת ולוקחת בערך 20 דקות. כל השלבים נעשים בממשקים של Supabase ו-Google, בלי לכתוב קוד.

> **חשוב:** את סיסמת בסיס הנתונים, את סיסמת האפליקציה של Gmail ואת ה-service_role key לא שולחים לאף אחד ולא מכניסים לקבצים בגיטהאב. הדבר היחיד שצריך להעביר הלאה הוא שני הערכים משלב 6.

---

## שלב 1: יצירת פרויקט ב-Supabase

1. נכנסים ל-[supabase.com](https://supabase.com) ונרשמים (אפשר עם חשבון GitHub או Google).
2. לוחצים **New project**.
3. ממלאים:
   - **Name:** `carapat`
   - **Database Password:** סיסמה חזקה. שומרים אותה אצלך (למשל במנהל סיסמאות), היא לא נדרשת בהמשך.
   - **Region:** `Central EU (Frankfurt)` (הקרוב ביותר לישראל).
4. לוחצים **Create new project** ומחכים כדקה-שתיים עד שהפרויקט מוכן.

## שלב 2: יצירת בסיס הנתונים

1. בתפריט הצד: **SQL Editor** ← **New query**.
2. פותחים בגיטהאב את הקובץ [`supabase/schema.sql`](../supabase/schema.sql), לוחצים על כפתור ההעתקה (Copy raw file) ומדביקים בעורך.
3. לוחצים **Run**. בסוף צריכה להופיע ההודעה `Success. No rows returned`.

## שלב 3: שליחת קודי כניסה דרך Gmail

שירות המייל המובנה של Supabase מיועד לבדיקות בלבד: הוא שולח רק לחברי הצוות של הפרויקט ומוגבל לשתי הודעות בשעה. לכן מחברים את חשבון ה-Gmail שלך.

**א. יצירת "סיסמת אפליקציה" ב-Google:**
1. נכנסים ל-[myaccount.google.com/security](https://myaccount.google.com/security).
2. מוודאים ש**אימות דו-שלבי** (2-Step Verification) מופעל. בלי זה האפשרות הבאה לא תופיע.
3. נכנסים ל-[myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords), נותנים שם (למשל `Supabase`) ולוחצים **Create**.
4. מופיעה סיסמה בת 16 תווים. מעתיקים אותה (בלי רווחים) לשלב הבא.

**ב. הגדרה ב-Supabase:** **Authentication** ← **Emails** ← לשונית **SMTP Settings** ← מפעילים **Enable Custom SMTP**:

| שדה | ערך |
| :--- | :--- |
| Sender email | כתובת ה-Gmail שלך |
| Sender name | `רכב משותף` |
| Host | `smtp.gmail.com` |
| Port | `465` |
| Username | כתובת ה-Gmail שלך |
| Password | סיסמת האפליקציה מסעיף א' |

לוחצים **Save**.

## שלב 4: נוסח המייל עם הקוד

כברירת מחדל Supabase שולח קישור, והאפליקציה עובדת עם קוד. לכן משנים שתי תבניות מייל:
**Authentication** ← **Emails** ← לשונית **Templates**.

בתבנית **Magic Link** ובתבנית **Confirm signup**, מחליפים את התוכן כך:

- **Subject:** `קוד הכניסה שלך לרכב המשותף`
- **Body:**

```html
<div dir="rtl" style="font-family: Arial, sans-serif">
  <h2>קוד הכניסה שלך</h2>
  <p style="font-size: 32px; font-weight: bold; letter-spacing: 6px">{{ .Token }}</p>
  <p>מזינים את הקוד באפליקציה. הקוד תקף לזמן קצר.</p>
</div>
```

לוחצים **Save** בכל תבנית.

## שלב 5: כתובת האפליקציה

**Authentication** ← **URL Configuration** ← **Site URL**: `https://ofirgoren-ux.github.io/CARAPAT/` ← **Save**.

## שלב 6: שני הערכים לחיבור

**Project Settings** (גלגל השיניים) ← **API Keys** (או **API** בפרויקטים ישנים). מעתיקים:

1. **Project URL**: נראה כמו `https://abcdefgh.supabase.co`. נמצא גם ב-**Project Settings** ← **Data API**.
2. **Publishable key**: מתחיל ב-`sb_publishable_`. בפרויקטים ישנים הוא נקרא **anon public**.

שני הערכים האלה ציבוריים ובטוחים: מותר לשלוח אותם ל-Claude בצ'אט, והם נכנסים לקובץ `config.js`. **לא** מעתיקים את ה-`secret` / `service_role` key.

## שלב 7: הרשמה ראשונה

אחרי שהערכים נכנסו ל-`config.js` והגרסה עלתה לאתר:

1. **אתה נרשם ראשון.** המשתמש הראשון שנרשם מקבל אוטומטית תפקיד "בעל תפקיד" (מנהל).
2. רק אחרי זה שולחים את הקישור לחברי הקבוצה.
3. בפרופיל, תחת **ניהול משתמשים**, אפשר לסמן מי נהג ולמנות בעלי תפקיד נוספים.

---

### פתרון תקלות

| מה קורה | מה לבדוק |
| :--- | :--- |
| הקוד לא מגיע למייל | תיקיית ספאם; הגדרות ה-SMTP בשלב 3; שסיסמת האפליקציה הועתקה בלי רווחים |
| "נשלחו יותר מדי בקשות" | **Authentication** ← **Rate Limits** ← מעלים את **Rate limit for sending emails** (למשל ל-30 בשעה) |
| מגיע קישור במקום קוד | התבניות בשלב 4 לא נשמרו, או שחסר בהן `{{ .Token }}` |
| האפליקציה מציגה "עדיין לא מחוברת לבסיס הנתונים" | הערכים ב-`config.js` עדיין לא הוחלפו |
| הפרויקט "מושהה" (Paused) | בתוכנית החינמית פרויקט מושהה אחרי שבוע בלי שימוש. נכנסים ל-Supabase ולוחצים **Restore** |
