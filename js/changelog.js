// Versie en wijzigingen. Bij elke update: VERSION ophogen (ook in sw.js) en bovenaan CHANGES een blok toevoegen.
// Elk punt is [Nederlands, Engels]. Na een update ziet iedereen dit één keer (zie whatsnew.js).
// Sinds 1.26.0 leest de pushserver (gymbie-push) dit bestand: het EERSTE punt van het bovenste blok wordt
// de tekst van de updatemelding. Houd de vorm aan: VERSION in enkele aanhalingstekens, v: '…' bovenaan het
// blok, punten als ['…', '…']. Een blok met only: 'android' of only: 'watch' (alleen wie een horloge heeft gekoppeld)
// geeft geen pushmelding en verschijnt alleen bij wie het aangaat.
export const VERSION = '1.36.0';

export const CHANGES = [
  {
    v: '1.36.0',
    date: '2026-12-30',
    items: [
      ['Nieuw: Gymbie is nu van glas. Liever zoals het was? Kies Klassiek bij Profiel › Instellingen › Kleuren.', 'New: Gymbie is now made of glass. Prefer how it was? Pick Classic under Profile › Settings › Colours.'],
      ['Werkt met al je kleuren, licht en donker. Je keuze geldt op al je toestellen.', 'Works with all your colours, light and dark. Your choice applies on all your devices.'],
    ],
  },
  {
    v: '1.35.0',
    date: '2026-12-30',
    items: [
      ['Nieuw: zet de loopband gewoon in je workout. Vul je tijd, snelheid en helling in; de afstand rekent Gymbie uit.', 'New: add the treadmill to your workout. Enter your time, speed and incline; Gymbie works out the distance.'],
      ['Ook voor de fiets, crosstrainer, roeimachine en traplopen: je vult de tijd en de stand in. Je vindt ze bij Oefening toevoegen, groep Cardio.', 'Also for the bike, elliptical, rowing machine and stair climber: enter the time and level. Find them under Add exercise, group Cardio.'],
      ['Wissel je van tempo? Voeg een blok toe. De volgende keer staan je waarden al klaar.', 'Changing pace? Add a block. Next time your values are already filled in.'],
    ],
  },
  {
    v: '1.34.1',
    date: '2026-12-29',
    only: 'watch',
    items: [
      ['Start je een workout op je horloge, dan ziet je telefoon dat nu binnen een paar tellen.', 'Start a workout on your watch and your phone now notices within a few seconds.'],
      ['Viel de verbinding even weg, dan stopte je telefoon soms met kijken tot je Gymbie opnieuw opende. Dat gaat nu vanzelf weer verder.', 'If the connection dropped, your phone sometimes stopped looking until you reopened Gymbie. It now carries on by itself.'],
    ],
  },
  {
    v: '1.34.0',
    date: '2026-12-29',
    items: [
      ['Nieuw: een reactie die niet kan, kun je nu melden. Tik onder de reactie op de drie puntjes.', 'New: you can now report a comment that isn’t okay. Tap the three dots below the comment.'],
      ['Bij Profiel › Account lees je wat Gymbie met je gegevens doet, en de huisregels voor reacties.', 'Under Profile › Account you can read what Gymbie does with your data, and the house rules for comments.'],
      ['Heb je een Garmin-horloge? We werken aan een app voor de Garmin-winkel. Het koppelen zit al klaar bij Profiel › Instellingen › Garmin.', 'Have a Garmin watch? We’re working on an app for the Garmin store. Pairing is already in place under Profile › Settings › Garmin.'],
    ],
  },
  {
    v: '1.33.1',
    date: '2026-12-26',
    only: 'watch',
    items: [
      ['Klaar voor versie 4 van Gymbie op je horloge: bij oefeningen met je lichaamsgewicht zie je alleen nog je herhalingen.', 'Ready for version 4 of Gymbie on your watch: bodyweight exercises now show only your reps.'],
      ['Hang je er gewicht aan, zoals bij dips met een gordel? Houd UP ingedrukt en kies Extra gewicht.', 'Adding weight, such as dips with a belt? Hold UP and choose Extra gewicht.'],
      ['Ook nieuw in versie 4: getallen typen, een stugger wiel, en alles werkt ook zonder touchscreen.', 'Also new in version 4: type numbers, a firmer wheel, and everything works without a touchscreen too.'],
    ],
  },
  {
    v: '1.33.0',
    date: '2026-12-24',
    go: { to: 'garmin', label: ['Naar Garmin', 'Go to Garmin'] },
    items: [
      ['Nieuw: je routes uit Garmin. Bij je runs en ritten buiten zie je nu de lijn die je liep of reed.', 'New: your routes from Garmin. Your outdoor runs and rides now show the line you ran or rode.'],
      ['Jij kiest wie ze ziet: alleen jij, vrienden zonder je begin- en eindpunt, of vrienden de hele route. Tot je kiest ziet alleen jij ze.', 'You choose who sees them: only you, friends without your start and finish, or friends the whole route. Until you choose, only you see them.'],
      ['Doe je een rondje vaker? Bewaar het met een naam en Gymbie zet je tijden onder elkaar.', 'Doing a route more often? Save it with a name and Gymbie lists your times together.'],
      ['Had je Garmin al gekoppeld? Installeer dan één keer de nieuwe opdracht. Hoe dat gaat staat bij Profiel › Instellingen › Garmin.', 'Already connected Garmin? Install the new shortcut once. You will find out how under Profile › Settings › Garmin.'],
    ],
  },
  {
    v: '1.32.0',
    date: '2026-12-23',
    go: { to: 'history', label: ['Bekijk je freezes', 'See your freezes'] },
    items: [
      ['Nieuw: streak freezes. Per 3 weken waarin je traint verdien je er een. Mis je een week, dan blijft je streak staan.', 'New: streak freezes. You earn one for every 3 weeks in which you train. Miss a week and your streak stays.'],
      ['Je eerdere trainingen tellen mee, dus misschien heb je er al een. Je ziet het bij Historie, met een sneeuwvlokje bij bevroren weken.', 'Your earlier sessions count, so you may already have one. Look under History, with a snowflake next to frozen weeks.'],
      ['Verberg getallen van je duurtrainingen voor je vrienden: open een training en tik op je tempo, tijd, afstand, hartslag of calorieën.', 'Hide numbers of your endurance sessions from your friends: open a session and tap your pace, time, distance, heart rate or calories.'],
      ['Altijd verbergen kan ook, bij Profiel › Account. Dat geldt meteen voor je oude trainingen.', 'You can also always hide them, under Profile › Account. That applies to your old sessions right away.'],
    ],
  },
  {
    v: '1.31.0',
    date: '2026-12-23',
    only: 'watch',
    items: [
      ['Train samen op je horloge en telefoon: start dezelfde workout op allebei en alles wat je logt loopt gelijk.', 'Train on your watch and phone together: start the same workout on both and everything you log stays in sync.'],
      ['Loopt er al een training op het andere toestel? Dan zie je dat en doe je met één tik mee.', 'Is a workout already running on the other device? You will see it and join with one tap.'],
      ['Op je horloge wissel je nu ook van oefening, voeg je sets en oefeningen toe of haal je ze weg.', 'On your watch you can now also swap exercises, and add or remove sets and exercises.'],
      ['Geen internet? Log gewoon door, later komt alles vanzelf weer bij elkaar.', 'No internet? Just keep logging, everything comes together again later.'],
    ],
  },
  {
    v: '1.30.0',
    date: '2026-12-22',
    items: [
      ['Workout per ongeluk verwijderd? Je vindt hem nog 30 dagen terug bij Verwijderde workouts, onderaan Training en in Profiel.', 'Deleted a workout by accident? You can still find it for 30 days under Deleted workouts, at the bottom of Training and in Profile.'],
      ['Dat geldt ook voor trainingen die je uit je historie verwijdert. Vlak na het verwijderen kun je het ook meteen ongedaan maken.', 'This also goes for sessions you delete from your history. Right after deleting you can undo it straight away.'],
      ['Al eerder een workout verwijderd die je wel hebt gedaan? Gymbie bouwt hem met één tik opnieuw op uit je laatste training.', 'Deleted a workout earlier that you did actually do? Gymbie rebuilds it from your last session with one tap.'],
    ],
  },
  {
    v: '1.29.0',
    date: '2026-12-22',
    items: [
      ['Binnenkort: Gymbie op je Garmin-horloge. We testen het nu in het klein. Bij jou verandert er nog niets.', 'Coming soon: Gymbie on your Garmin watch. We are testing it on a small scale now. Nothing changes for you yet.'],
      ['Test je mee? Koppel je horloge bij Profiel › Instellingen › Garmin. Je workouts staan dan op je horloge en je sets komen vanzelf in je geschiedenis.', 'Are you a tester? Pair your watch under Profile › Settings › Garmin. Your workouts are then on your watch and your sets go into your history automatically.'],
    ],
  },
  {
    v: '1.28.0',
    date: '2026-12-22',
    go: { to: 'food', label: ['Naar Voeding', 'Go to Food'] },
    items: [
      ['Geef je eigen maaltijden een foto: tik bij het maken of aanpassen van een maaltijd op Foto toevoegen.', 'Give your own meals a photo: tap Add photo when you make or edit a meal.'],
      ['Je ziet de foto bij je maaltijden en in je dagboek, ook op je andere toestellen.', 'You see the photo with your meals and in your diary, on your other devices too.'],
      ['Met plus en min pas je de hoeveelheid snel aan bij producten, Snel kcal en het aantal porties van een recept.', 'Use plus and minus to quickly change the amount for products, Quick kcal and the number of servings of a recipe.'],
    ],
  },
  {
    v: '1.27.0',
    date: '2026-12-21',
    items: [
      ['Zet je workouts in je eigen volgorde: tik op ⇅ naast Workouts en sleep ze, of gebruik de pijltjes.', 'Put your workouts in your own order: tap ⇅ next to Workouts and drag them, or use the arrows.'],
      ['Volgorde wijzigen kan ook via ⋯ bij een workout.', 'You can also change the order via ⋯ on a workout.'],
      ['De volgorde gaat mee naar je andere toestellen en geldt ook bij het kiezen van een workout in je planning.', 'The order syncs to your other devices and is also used when you pick a workout in your planning.'],
    ],
  },
  {
    v: '1.26.0',
    date: '2026-12-21',
    go: { to: 'friends', label: ['Naar Vrienden', 'Go to Friends'] },
    items: [
      ['Krijg een melding als een vriend een training logt: zet het belletje aan op het profiel van die vriend.', 'Get notified when a friend logs a workout: turn on the bell on their profile.'],
      ['Ook een melding als iemand met een emoji op jouw reactie reageert, en bij nieuwe reacties onder workouts waar jij ook reageerde.', 'Also get notified when someone reacts to your comment with an emoji, and about new comments on workouts you commented on.'],
      ['Voortaan een melding als er een nieuwe versie van Gymbie is. Uitzetten kan in Instellingen › Meldingen.', 'From now on you get a notification when a new version of Gymbie is out. Turn it off in Settings › Notifications.'],
    ],
  },
  {
    v: '1.25.0',
    date: '2026-12-21',
    go: { to: 'friends', label: ['Naar Vrienden', 'Go to Friends'] },
    items: [
      ['Reageer met een emoji op workouts en reacties van vrienden: 👍 🔥 💪 👏 😂 😮 ❤️. Houd de knop ingedrukt, of tik op 🙂+. Gewoon tikken geeft nog steeds een duimpje.', 'React with an emoji to friends\' workouts and comments: 👍 🔥 💪 👏 😂 😮 ❤️. Press and hold the button, or tap 🙂+. A normal tap still gives a thumbs up.'],
      ['Je ziet welke emoji\'s je workout kreeg, en in de melding staat welke emoji je vriend koos.', 'You see which emojis your workout got, and the notification shows which emoji your friend chose.'],
    ],
  },
  {
    v: '1.24.0',
    date: '2026-12-21',
    go: { to: 'plan', label: ['Naar Planning', 'Go to Planning'] },
    items: [
      ['Planning: maak een eenmalige week, bijvoorbeeld voor de kerstweek. Tik op Nieuwe planning › Eenmalige week en kies de week. Die week geldt dan alleen; daarna gaat je vaste routine vanzelf verder.', 'Planning: make a one-off week, for example for the holidays. Tap New plan › One-off week and choose the week. It only applies that week; after that your regular routine carries on.'],
      ['Twee trainingen op een dag, de tweede optioneel? Tik op de dag › Deze dag aanpassen en zet Optioneel aan bij die training. Doe je hem niet, dan telt hij niet als gemist.', 'Two workouts on one day, the second optional? Tap the day › Adjust this day and turn on Optional for that workout. Skip it and it does not count as missed.'],
      ['Duurschema: trainingen kunnen nu optioneel zijn (zoals een brick-run). Ze hebben een gestippelde rand en tellen niet mee als je ze overslaat.', 'Endurance plan: sessions can now be optional (like a brick run). They have a dashed border and do not count when you skip them.'],
      ['Garmin: krachttrainingen komen nu ook binnen. Hoort er een workout bij die je in Gymbie logde, dan krijgt die de hartslag en kcal erbij. Anders zie je hem als losse workout uit Garmin.', 'Garmin: strength workouts now come in too. If it belongs to a workout you logged in Gymbie, that workout gets the heart rate and kcal. Otherwise you see it as a separate workout from Garmin.'],
    ],
  },
  {
    v: '1.23.0',
    date: '2026-12-18',
    go: { to: 'food', label: ['Naar Voeding', 'Go to Food'] },
    items: [
      ['Voeding: maak je eigen maaltijden, zoals Kipwraps met 100 g kip en 1 wrap per portie. Ga naar Toevoegen › Maaltijden › Nieuwe maaltijd.', 'Food: make your own meals, like chicken wraps with 100 g chicken and 1 wrap per serving. Go to Add › Meals › New meal.'],
      ['Bij het toevoegen kies je het aantal porties: bij 2 porties rekent Gymbie alles keer twee. Kook je een hele pan? Zet bij de maaltijd hoeveel porties het geeft.', 'When adding, choose the number of servings: at 2 servings Gymbie doubles everything. Cooking a whole pan? Set how many servings it makes.'],
      ['Snel kcal heeft nu een portie en een aantal: vul de waarden in voor 1 portie en Gymbie rekent het totaal uit.', 'Quick kcal now has a serving and a count: enter the values for 1 serving and Gymbie works out the total.'],
    ],
  },
  {
    v: '1.22.0',
    date: '2026-12-17',
    items: [
      ['Duurschema: staat een training bij de verkeerde, tik dan in je schema op de training en kies Andere training kiezen. Je ziet al je trainingen van die sport in die week en tikt de goede aan; de vorige komt weer open te staan.', 'Endurance plan: if a session is linked to the wrong one, tap it in your plan and choose Choose another session. You see all your sessions of that sport that week and tap the right one; the previous one becomes open again.'],
      ['Garmin koppelt slimmer: niet meer de eerste open training van de week, maar de training op dezelfde dag of met de duur die het best past.', 'Garmin links smarter: no longer the first open session of the week, but the one on the same day or with the closest duration.'],
      ['Vrienden: bij Voor jou zie je eerst de 3 nieuwste meldingen. Tik op Toon meer om de rest te zien.', 'Friends: For you first shows the 3 newest notifications. Tap Show more to see the rest.'],
    ],
  },
  {
    v: '1.21.5',
    date: '2026-12-17',
    go: { to: 'garmin', label: ['Garmin instellen', 'Set up Garmin'] },
    items: [
      ['Garmin: Gymbie weigerde de lijst met trainingen als niet elke training dezelfde gegevens had (bijvoorbeeld een loop met afstand en een krachttraining zonder). De nieuwe opdracht lost dat op. Verwijder je oude opdracht en installeer hem opnieuw via Opdracht installeren.', 'Garmin: Gymbie refused the list of workouts when not every workout had the same data (for example a run with distance and a strength workout without). The new shortcut fixes this. Delete your old shortcut and install it again via Install shortcut.'],
    ],
  },
  {
    v: '1.21.4',
    date: '2026-12-17',
    go: { to: 'garmin', label: ['Garmin instellen', 'Set up Garmin'] },
    items: [
      ['Garmin: de opdracht stuurde alleen je eerste training door. De nieuwe opdracht stuurt de hele lijst, en ook HRV en rusthartslag. Verwijder je oude opdracht en installeer hem opnieuw via Opdracht installeren.', 'Garmin: the shortcut only passed on your first workout. The new shortcut sends the whole list, plus HRV and resting heart rate. Delete your old shortcut and install it again via Install shortcut.'],
    ],
  },
  {
    v: '1.21.3',
    date: '2026-12-17',
    go: { to: 'garmin', label: ['Garmin instellen', 'Set up Garmin'] },
    items: [
      ['Garmin: plak je per ongeluk je oude koppeltekst in het sleutelveld, dan haalt Gymbie de oude code er nu zelf uit. Zo krijg je altijd een koppeltekst die werkt.', 'Garmin: if you paste your old link text into the key field by mistake, Gymbie now removes the old code itself, so you always get a link text that works.'],
    ],
  },
  {
    v: '1.21.2',
    date: '2026-12-17',
    go: { to: 'garmin', label: ['Garmin instellen', 'Set up Garmin'] },
    items: [
      ['Opdracht installeren voor Garmin: de knop opent nu een pagina in Safari met een knop Download de opdracht, zodat je hem echt kunt downloaden en toevoegen.', 'Installing the Garmin shortcut: the button now opens a page in Safari with a Download the shortcut button, so you can actually download and add it.'],
    ],
  },
  {
    v: '1.21.1',
    date: '2026-12-17',
    go: { to: 'garmin', label: ['Garmin instellen', 'Set up Garmin'] },
    items: [
      ['Opdracht installeren voor Garmin werkt nu: de knop opent Safari, waar je de opdracht downloadt en toevoegt.', 'Installing the Garmin shortcut now works: the button opens Safari, where you download and add the shortcut.'],
    ],
  },
  {
    v: '1.21.0',
    date: '2026-12-17',
    go: { to: 'garmin', label: ['Garmin instellen', 'Set up Garmin'] },
    items: [
      ['Garmin werkt nu via een opdracht op je iPhone: die haalt je trainingen, HRV en rusthartslag op bij Garmin en zet ze klaar voor Gymbie. Garmin liet de server van Gymbie niet toe.', 'Garmin now works through a shortcut on your iPhone: it fetches your sessions, HRV and resting heart rate from Garmin and hands them to Gymbie. Garmin didn’t allow Gymbie’s server.'],
      ['Instellen doe je één keer bij Profiel › Instellingen › Garmin. Daarna loopt het vanzelf, bijvoorbeeld elke ochtend.', 'Set it up once under Profile › Settings › Garmin. After that it runs by itself, for example every morning.'],
      ['Je Garmin-sleutel staat alleen nog in de opdracht op je iPhone, niet meer in Gymbie.', 'Your Garmin key now lives only in the shortcut on your iPhone, no longer in Gymbie.'],
    ],
  },
  {
    v: '1.20.0',
    date: '2026-12-17',
    go: { to: 'garmin', label: ['Garmin koppelen', 'Connect Garmin'] },
    items: [
      ['Koppel je Garmin: je runs, ritten en zwemtrainingen komen vanzelf in Gymbie en worden afgevinkt in je duurschema.', 'Connect your Garmin: your runs, rides and swims show up in Gymbie automatically and are ticked off in your endurance plan.'],
      ['Herstel-check in Duur: je HRV van afgelopen nacht en je rusthartslag laten zien of je vandaag beter rustig aan doet.', 'Recovery check in Endurance: last night’s HRV and your resting heart rate show whether to take it easy today.'],
      ['Alle instellingen staan nu bij elkaar onder Profiel › Instellingen.', 'All settings are now together under Profile › Settings.'],
    ],
  },
  {
    v: '1.19.0',
    date: '2026-12-17',
    go: { to: 'settings', label: ['Naar Instellingen', 'Go to Settings'] },
    items: [
      ['Nieuw: Duursport. Zet het aan in Profiel › Instellingen, dan wissel je op Training tussen Gym en Duur.', 'New: Endurance. Turn it on in Profile › Settings, then switch between Gym and Endurance on Training.'],
      ['In Duur zie je je schema voor hardlopen, fietsen en zwemmen: je volgende training met hartslagzone en afstand, alle weken per fase, je voortgang en je vaste rondjes.', 'Endurance shows your running, cycling and swimming plan: your next session with heart-rate zone and distance, all weeks by phase, your progress and your usual loops.'],
      ['Een nieuw schema importeer je met hulp van Claude: kopieer de opdracht, stuur hem met je schema naar Claude en plak het antwoord in Gymbie.', 'Import a new plan with help from Claude: copy the prompt, send it to Claude with your plan and paste the reply into Gymbie.'],
      ['Wat je doet wordt een gewone cardiotraining, dus het staat ook in je historie en je statistieken.', 'What you do becomes a normal cardio session, so it also shows in your history and stats.'],
    ],
  },
  {
    v: '1.18.0',
    date: '2026-12-16',
    go: { to: 'plan', label: ['Naar je routine', 'Go to your routine'] },
    items: [
      ['Keuzedagen: zet meerdere trainingen op een dag en kies "Eén kiezen". Dan staat er bijvoorbeeld "Chest of Back of Hardlopen", en één ervan doen is genoeg.', 'Choice days: put several sessions on a day and pick "Pick one". Then it says e.g. "Chest or Back or Running", and doing one of them is enough.'],
      ['Wat je die week al gedaan hebt, verdwijnt vanzelf uit de keuze op andere dagen. Chest op maandag gedaan? Dan staat er donderdag alleen nog Back.', 'What you already did that week disappears from the choice on other days. Did Chest on Monday? Then Thursday only shows Back.'],
      ['Mag rust ook? Zet "Rust mag ook" aan, dan wordt het "Chest of Back of rust".', 'Is rest fine too? Turn on "Rest is fine too" and it becomes "Chest or Back or rest".'],
    ],
  },
  {
    v: '1.17.0',
    date: '2026-12-16',
    go: { to: 'plan', label: ['Naar je routine', 'Go to your routine'] },
    items: [
      ['In je routine kun je een training nu optioneel maken, bijvoorbeeld "Wielrennen of rust" op maandag en donderdag.', 'You can now make a session optional in your routine, for example "Cycling or rest" on Monday and Thursday.'],
      ['Gefietst op maandag? Dan wordt donderdag vanzelf een rustdag. Niet gefietst? Dan blijft hij donderdag staan, en maandag telt niet als gemist.', 'Cycled on Monday? Then Thursday turns into a rest day automatically. Didn’t cycle? Then it stays on Thursday, and Monday doesn’t count as missed.'],
      ['Kies zelf hoe vaak per week: bijvoorbeeld 2× wielrennen, verdeeld over drie mogelijke dagen.', 'Choose how often per week: for example cycling 2×, spread over three possible days.'],
    ],
  },
  {
    v: '1.16.0',
    date: '2026-12-16',
    go: { to: 'plan', label: ['Plan je week', 'Plan your week'] },
    items: [
      ['Plan je trainingen: maak een routine met per dag een workout, cardio of rust. Bijvoorbeeld ma Chest, di Back, wo rust. Of een cyclus zoals Push, Pull, Legs, Rust.', 'Plan your training: create a routine with a workout, cardio or rest for each day. For example Mon Chest, Tue Back, Wed rest. Or a cycle like Push, Pull, Legs, Rest.'],
      ['Bij Training zie je je week. Vandaag start je de geplande workout met één tik, en wat je gedaan hebt wordt afgevinkt.', 'Workout shows your week. Start today’s planned workout with one tap, and what you did gets ticked off.'],
      ['Past het een dag niet? Verplaats hem naar morgen of wissel twee dagen. Je routine blijft hetzelfde.', 'Doesn’t a day work out? Move it to tomorrow or swap two days. Your routine stays the same.'],
      ['Nieuw: hardlopen, wielrennen en zwemmen loggen, met tijd, afstand, tempo, hartslag en hoe het voelde. Je ziet ze in je historie, bij je statistieken en bij je vrienden.', 'New: log running, cycling and swimming, with time, distance, pace, heart rate and how it felt. They show up in your history, your stats and for your friends.'],
    ],
  },
  {
    v: '1.15.0',
    date: '2026-12-16',
    items: [
      ['Nieuwe gym? Neem je workouts van een andere gym over, zodat je overal hetzelfde schema doet. Mist er een apparaat, dan kies je per gym een alternatief.', 'New gym? Bring along your workouts from another gym, so you follow the same schedule everywhere. Missing a machine? Pick an alternative per gym.'],
      ['Gymbie kan je gym zelf kiezen als je er bent. Tik bij Profiel › Gyms op het speldje als je in je gym bent. Die locatie blijft op je telefoon.', 'Gymbie can pick your gym by itself when you’re there. Tap the pin in Profile › Gyms while you’re at your gym. That location stays on your phone.'],
      ['Updates zijn betrouwbaarder: komt er iets niet goed binnen, dan houdt Gymbie de versie die werkt.', 'More reliable updates: if something doesn’t download properly, Gymbie keeps the version that works.'],
    ],
  },
  {
    v: '1.14.2',
    date: '2026-12-13',
    only: 'android', // optioneel: de melding na een update alleen op Android tonen
    items: [
      ['Android: werkt er iets niet? Meld het via Profiel › Probleem melden. Je kiest zelf naar wie je het stuurt.', 'Android: something not working? Report it via Profile › Report a problem. You choose who to send it to.'],
    ],
  },
  {
    v: '1.14.1',
    date: '2026-12-13',
    items: [
      ['Gymbie is nu ook aangepast voor Android. Heb je vrienden met een Android-telefoon? Stuur ze gerust de link.', 'Gymbie is now adapted for Android too. Got friends with an Android phone? Feel free to send them the link.'],
      ['Android: de terugknop sluit nu eerst het open venster, in plaats van de app.', 'Android: the back button now closes the open window first, instead of the app.'],
      ['Android: installeren als app kan via de knop bij Training of via Profiel.', 'Android: install it as an app with the button under Workout or via Profile.'],
      ['Op de iPhone werkt alles zoals je gewend bent.', 'On iPhone everything works the way you’re used to.'],
    ],
  },
  {
    v: '1.14.0',
    date: '2026-12-09',
    go: { to: 'colors', label: ['Kleuren kiezen', 'Pick colours'] }, // optioneel: knop in de melding naar dit scherm
    items: [
      ['Nieuw in Profiel: Kleuren. Kies uit zes kleurenpaletten: Gymbie, Nachtblauw, Zonsondergang, Oceaan, Bos en Framboos.', 'New in Profile: Colours. Pick one of six colour palettes: Gymbie, Midnight, Sunset, Ocean, Forest and Raspberry.'],
      ['Kies zelf Licht, Donker of Automatisch (volgt je telefoon).', 'Choose Light, Dark or Automatic (follows your phone).'],
      ['Je kleuren gelden meteen, en als je bent ingelogd ook op je andere apparaten.', 'Your colours apply right away, and on your other devices too when you’re logged in.'],
    ],
  },
  {
    v: '1.13.0',
    date: '2026-12-08',
    items: [
      ['Eten alvast vooruit loggen: blader naar morgen, of tik op de datum en kies een dag.', 'Log food ahead: go to tomorrow, or tap the date and pick a day.'],
      ['Eigen eetmomenten, zoals Brunch tussen ontbijt en lunch. Ze komen elke dag terug.', 'Your own eating moments, like Brunch between breakfast and lunch. They come back every day.'],
      ['Maaltijd klaarzetten: kopieer een eetmoment naar morgen via ⋯.', 'Prep a meal: copy an eating moment to tomorrow via ⋯.'],
      ['Standen (hoogte enz.), extra gewicht en stap horen nu bij het kabelstation: wissel je van station, dan wisselen ze mee.', 'Settings (height etc.), extra weight and step now belong to the cable station: switch stations and they switch too.'],
    ],
  },
  {
    v: '1.12.0',
    date: '2026-12-07',
    items: [
      ['Zoeken gaat nu vanzelf ook online: stop even met typen en de producten verschijnen onder "Online".', 'Search now goes online by itself: pause typing and products appear under "Online".'],
      ['Geen internet? Dan zie je gewoon je eigen producten en de basisproducten.', 'No internet? You simply see your own products and the basic foods.'],
      ['Rustigere lijsten: de bron (Open Food Facts, NEVO) staat niet meer bij elk product, alleen onderaan.', 'Cleaner lists: the source (Open Food Facts, NEVO) is no longer shown on every product, only at the bottom.'],
    ],
  },
  {
    v: '1.11.0',
    date: '2026-12-07',
    items: [
      ['Producten hebben nu een foto: in de zoekresultaten, bij de hoeveelheid en in je dagboek.', 'Products now have a photo: in search results, on the amount screen and in your diary.'],
      ['Foto’s komen van Open Food Facts; producten die je al gebruikte krijgen hun foto vanzelf.', 'Photos come from Open Food Facts; products you already used get their photo automatically.'],
      ['Geen foto? Bij de eerste keer loggen kun je er zelf een maken. Tik later op de foto om hem te vervangen.', 'No photo? You can take one yourself the first time you log it. Tap the photo later to replace it.'],
      ['Basisproducten (NEVO) hebben een icoontje per soort, zoals fruit, vlees of zuivel.', 'Basic foods (NEVO) have an icon per type, such as fruit, meat or dairy.'],
    ],
  },
  {
    v: '1.10.0',
    date: '2026-12-07',
    items: [
      ['Na een update zie je voortaan één keer wat er nieuw is.', 'After an update you now see once what\'s new.'],
      ['Staat er een nieuwe versie klaar, dan verschijnt onderin "Vernieuwen" zodat je hem meteen krijgt.', 'When a new version is ready, a "Refresh" bar appears at the bottom so you get it right away.'],
      ['Alle updates teruglezen kan onder Profiel › Wat is er nieuw.', 'Read all updates again under Profile › What\'s new.'],
    ],
  },
  {
    v: '1.9.0',
    date: '2026-12-07',
    items: [
      ['Nieuwe tab Voeding: houd per dag kcal, eiwit, koolhydraten en vet bij.', 'New Food tab: track kcal, protein, carbs and fat per day.'],
      ['Scan de barcode van een product of zoek in ruim 2.200 basisproducten (NEVO).', 'Scan a product barcode or search over 2,200 basic foods (NEVO).'],
      ['Stel doelen in, met rekenhulp en extra kcal op trainingsdagen.', 'Set goals, with a calculator and extra kcal on training days.'],
      ['Sla vaste maaltijden op en voeg ze in één tik toe.', 'Save meals and add them with one tap.'],
      ['Oefeningen staan nu onder een knop op het Training-scherm.', 'Exercises are now behind a button on the Training screen.'],
    ],
  },
  {
    v: '1.8.0',
    date: '2026-12-06',
    items: [
      ['Kies per oefening het materiaal (via ⋯), met eigen vorige keer, records en notitie.', 'Pick the equipment per exercise (via ⋯), with its own last time, records and note.'],
      ['De notitie bij een oefening blijft staan per gym.', 'The note on an exercise now stays per gym.'],
      ['Nieuwe records: meeste herhalingen en meeste volume.', 'New records: most reps and most volume.'],
      ['Na je workout zie je een overzicht met je records.', 'After your workout you see a summary with your records.'],
    ],
  },
  {
    v: '1.7.0',
    date: '2026-12-04',
    items: [
      ['Reageer op workouts van vrienden en geef duimpjes.', 'Comment on friends\' workouts and give likes.'],
      ['Samen getraind? Koppel jullie workouts en vergelijk ze naast elkaar.', 'Trained together? Link your workouts and compare them side by side.'],
      ['Doomscroll-melding als je pauze te lang duurt (zet je zelf aan).', 'Doomscroll alert when your break runs too long (turn it on yourself).'],
    ],
  },
  {
    v: '1.6.0',
    date: '2026-12-03',
    items: [
      ['Pushmeldingen als je rust voorbij is of je pauze te lang duurt.', 'Push notifications when your rest is over or your break runs too long.'],
    ],
  },
  {
    v: '1.5.0',
    date: '2026-12-03',
    items: [
      ['Veeg een set weg, met ongedaan maken.', 'Swipe a set away, with undo.'],
      ['Grotere knoppen tijdens je workout.', 'Bigger buttons during your workout.'],
      ['Kabelstations per gym, en kudos voor vrienden.', 'Cable stations per gym, and kudos for friends.'],
    ],
  },
  {
    v: '1.4.0',
    date: '2026-11-25',
    items: [
      ['Vrienden: bekijk elkaars workouts en schema\'s en kies zelf wat je deelt.', 'Friends: see each other\'s workouts and plans and choose what you share.'],
    ],
  },
];

// -1, 0 of 1, bijv. cmpVer('1.9.0', '1.10.0') === -1
export function cmpVer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}
