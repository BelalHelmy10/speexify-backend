// Original material in the IELTS format, for tests and for trying the pages.
const gap = (kind, from, to, title, limit, lines) => ({ kind, from, to, title, limit, reuse: false, lines, options: [], questions: [] });
const S = (speaker, text) => ({ speaker, text });

export const listening1 = () => ({
  topic: "joining a community garden", context: "a woman phoning a community garden to ask about renting a plot",
  speakers: [{ id: "Tom", gender: "male", accent: "Australian" }, { id: "Helen", gender: "female", accent: "British" }],
  script: [
    S("Tom", "Good morning, Millbrook Community Garden, Tom speaking. How can I help?"),
    S("Helen", "Oh, hello. I'm ringing about renting one of your plots. A friend of mine has one and she's always giving us the most wonderful tomatoes, so I thought, well, why not have a go myself?"),
    S("Tom", "Lovely. We do have a few free at the moment, so you've picked a good time. Let me take some details first. What's your name, please?"),
    S("Helen", "It's Helen Marlowe. That's M-A-R-L-O-W-E."),
    S("Tom", "With an E at the end. Thank you. And your address?"),
    S("Helen", "I'm at 48 Fenton Road. Well, I say that, we've just moved. That was the old flat. It's 16 Orchard Lane now."),
    S("Tom", "Orchard Lane, number 16. That's only round the corner from us, isn't it? You could walk here in five minutes."),
    S("Helen", "Exactly, that's what gave me the idea. My phone number's 07700 900 418, if you need it."),
    S("Tom", "07700 900 418. Great. Now, have you done much gardening before?"),
    S("Helen", "Not really. I grew a few herbs on the balcony at the old place, but nothing serious. I'd mostly like to grow vegetables. My husband wanted flowers, but I'm afraid he's been outvoted by the children."),
    S("Tom", "Ha, fair enough. So vegetables it is. In that case I'd suggest one of our small plots to begin with. People often take a large one and then find it's too much work."),
    S("Helen", "That sounds sensible. And how much would that be?"),
    S("Tom", "The large ones are £75 a year. The small ones used to be £40, but they went up in January, so it's £45 now. That covers water as well."),
    S("Helen", "Oh, that's very reasonable. And when could I start?"),
    S("Tom", "Well, the paperwork takes about a week, so let's say from the 12th of March. Would that suit you?"),
    S("Helen", "Perfect. That gives me time to read a book or two about it."),
    S("Tom", "Good idea. Now, there are a few things you ought to know before you come down here. First of all, the gate. We don't give out keys any more, because people kept losing them. There's a code instead, and we'll send it to you by email. It changes every month."),
    S("Helen", "By email. Right, I'll look out for it."),
    S("Tom", "Then tools. We've got a shed with spades, forks and so on, and you're welcome to use anything in there. The one thing you'll need to bring yourself is gloves. We had some once, but they never seemed to last."),
    S("Helen", "Gloves. That's no problem, I've got a pair somewhere. Is there anywhere to park? I'll need to bring some plants in the car at some point."),
    S("Tom", "There is, but the car park belongs to the school next door, so you can only use it at weekends. During the week it's best to leave the car on the main road."),
    S("Helen", "OK, weekends only. And do I need to come at particular times?"),
    S("Tom", "No, any time it's light. We do ask everybody to help out once a month, though. It's nothing much, a bit of painting or tidying the paths. We always do that on a Sunday, and there's soup for everybody afterwards."),
    S("Helen", "That sounds rather nice, actually. A good way to meet people."),
    S("Tom", "It is. Most of the regulars have become friends that way. Right, I think that's everything. I'll put the form in the post today. If you've got any questions, the person to ask is our secretary. Her name's Priya, and she's in the office on Tuesday mornings."),
    S("Helen", "Priya, Tuesday mornings. Thank you so much, Tom. You've been really helpful."),
    S("Tom", "My pleasure. We'll see you in March."),
  ],
  groups: [
    gap("form", 1, 6, "Millbrook Community Garden: new member", "ONE WORD AND/OR A NUMBER", ["Name: Helen [[1]]", "Address: 16 [[2]] Lane", "Phone: 07700 900 418", "Wants to grow: [[3]]", "Size of plot: [[4]]", "Cost for one year: £ [[5]]", "Start date: 12th [[6]]"]),
    gap("notes", 7, 10, "Information for new members", "ONE WORD ONLY", ["Gate code is sent by [[7]] and changes every month", "Members must bring their own [[8]]", "Car park can only be used at [[9]]", "Everyone helps once a month, always on a [[10]]"]),
  ],
  answers: [
    [1, ["Marlowe"], "That's M-A-R-L-O-W-E."], [2, ["Orchard"], "It's 16 Orchard Lane now."], [3, ["vegetables"], "I'd mostly like to grow vegetables."], [4, ["small"], "I'd suggest one of our small plots to begin with."],
    [5, ["45"], "so it's £45 now"], [6, ["March"], "let's say from the 12th of March"], [7, ["email", "e-mail"], "we'll send it to you by email"], [8, ["gloves"], "The one thing you'll need to bring yourself is gloves."],
    [9, ["weekends"], "you can only use it at weekends"], [10, ["Sunday"], "We always do that on a Sunday"],
  ].map(([n, accept, proof]) => ({ n, accept, proof })),
});

export const reading1 = () => {
  const paragraphs = [
    "For most of history, people who wanted to know the time after dark had to guess. Water clocks existed in several ancient cities, but they were expensive, they needed constant attention, and in cold weather they froze. The simplest answer to the problem came from an object that almost every household already owned. A candle burns at a fairly steady rate, and if its length is marked in advance, the marks become hours. Nobody knows who first noticed this, and it is quite possible that the idea appeared in many places without any contact between them.",
    "The early versions were plain. A maker would pour wax around a cord, let it harden, and scratch lines along one side. Owners soon discovered the weakness of the method. A candle placed near a window burned faster than one in a closed room, and wax made from animal fat behaved differently from wax made by bees. Two candles from the same workshop could disagree by a quarter of an hour before midnight. Some households solved this by putting the candle inside a lantern with thin sides of horn, which let the light out and kept the wind away.",
    "The next improvement was sound. A small metal nail was pushed into the wax at the chosen hour. When the flame reached it, the wax softened, the nail dropped, and it struck a dish below with a noise loud enough to wake a sleeper. This gave ordinary people something that had been a luxury, a reliable alarm. Bakers, who had to light their ovens long before sunrise, are thought to have been among the most enthusiastic users, and travellers carried short candles prepared for a single night.",
    "In East Asia the same need produced a different solution. Instead of wax, craftsmen used incense, a powder that glows without a flame. It was laid in a long, winding track pressed into a tray of ash, and it burned slowly along the path. Because there was no flame to bend in the wind, incense clocks were more accurate than candles. They were also safer in wooden buildings. Some trays contained several kinds of incense, so that a change of smell told people in the room that an hour had passed, even with their eyes closed.",
    "Mechanical clocks began to appear in European towns in the fourteenth century, yet they did not push the older methods aside at once. Tower clocks were public machines. They were heavy, they cost a fortune, and their bells could not be heard in distant villages. Inside the home, wax and incense remained the practical choice for several hundred years. It was only when small, cheap clocks could be made in large numbers that the candle finally became nothing more than a source of light.",
    "Modern researchers have tested copies of these devices. In one series of trials, volunteers made candles by hand and burned them in rooms of different temperatures. In still air, the best of them lost less than five minutes over four hours, which is better than many of the first mechanical clocks could manage. The volunteers also reported something unexpected. Looking at a candle to read the time, they said, made them feel that time was a thing that was used up, and not simply a number that changed.",
    "That feeling may be why the burning clock has never completely disappeared. A few makers still sell marked candles, mainly as gifts, and some teachers use them to help young children understand how long a lesson lasts. The appeal is easy to see. A digital display tells us what time it is. A candle shows us how much of it is left.",
  ];
  const statements = [["Water clocks could stop working in low temperatures.", "TRUE", "in cold weather they froze"], ["Historians agree on where the candle clock was invented.", "FALSE", "Nobody knows who first noticed this"], ["Candles made from animal fat were cheaper than those made by bees.", "NOT GIVEN", "wax made from animal fat behaved differently from wax made by bees"], ["A lantern could make a candle clock more dependable.", "TRUE", "which let the light out and kept the wind away"], ["Bakers were the first people to use a nail as an alarm.", "NOT GIVEN", "Bakers, who had to light their ovens long before sunrise"]];
  const headings = [["i", "A clock that used more than one sense"], ["ii", "Why old methods survived a new invention"], ["iii", "A problem with the raw materials"], ["iv", "Results that surprised the testers"], ["v", "The high price of beeswax"], ["vi", "A government plan for public time"]];
  return {
    topic: "candle and incense clocks", title: "Clocks that burned", paragraphs: paragraphs.map((text, i) => ({ letter: "ABCDEFG"[i], heading: "", text })),
    groups: [
      { kind: "tfng", from: 1, to: 5, title: "", limit: "ONE WORD ONLY", reuse: false, lines: [], options: [], questions: statements.map(([text], i) => ({ n: i + 1, text, options: [] })) },
      { kind: "headings", from: 6, to: 8, title: "List of headings", limit: "ONE WORD ONLY", reuse: false, lines: [], options: headings.map(([key, text]) => ({ key, text })), questions: ["D", "E", "F"].map((l, i) => ({ n: 6 + i, text: `Paragraph ${l}`, options: [] })) },
      gap("sentences", 9, 13, "", "NO MORE THAN TWO WORDS", ["To wake a sleeper, a [[9]] fell from the candle at the chosen hour.", "Incense was placed in a track in a tray of [[10]].", "The first mechanical clocks were built for [[11]] and could not be heard far away.", "Volunteers got the best results in [[12]].", "Today marked candles are mostly sold as [[13]]."]),
    ],
    answers: [
      ...statements.map(([, a, proof], i) => ({ n: i + 1, accept: [a], proof })),
      { n: 6, accept: ["i"], proof: "a change of smell told people in the room that an hour had passed" }, { n: 7, accept: ["ii"], proof: "they did not push the older methods aside at once" }, { n: 8, accept: ["iv"], proof: "The volunteers also reported something unexpected." },
      { n: 9, accept: ["metal nail", "nail"], proof: "A small metal nail was pushed into the wax" }, { n: 10, accept: ["ash"], proof: "pressed into a tray of ash" }, { n: 11, accept: ["European towns", "towns"], proof: "Mechanical clocks began to appear in European towns" }, { n: 12, accept: ["still air"], proof: "In still air, the best of them lost less than five minutes" }, { n: 13, accept: ["gifts"], proof: "mainly as gifts" },
    ],
  };
};
export const writing1 = () => ({ topic: "how people travel to work", statement: "The chart below shows how people in one city travelled to work in 2005, 2015 and 2025.", question: "", bullets: [], opening: "", chart: { type: "bar", title: "Travel to work in one city, 2005–2025", unit: "% of workers", labels: ["Car", "Bus", "Train", "Bicycle", "On foot"], series: [{ name: "2005", values: [52, 21, 14, 4, 9] }, { name: "2015", values: [45, 18, 20, 9, 8] }, { name: "2025", values: [31, 17, 27, 16, 9] }] } });
export const speaking = () => ({
  part1: [{ topic: "Work or studies", questions: ["Do you work or are you a student?", "What do you like most about it?", "What is the hardest part of your day?", "Would you like to do something different in the future?"] }, { topic: "Weekends", questions: ["What do you usually do at weekends?", "Do you prefer busy weekends or quiet ones?", "What did you do last weekend?", "Were your weekends different when you were a child?"] }, { topic: "Maps", questions: ["Do you often use maps?", "Do you prefer paper maps or maps on a phone?", "Who taught you to read a map?", "Do you think children should learn to use maps at school?"] }],
  part2: { topic: "Describe a time when you got lost.", points: ["where you were going", "how you got lost", "what you did to find your way"], explain: "how you felt about it afterwards", after: ["Do you often get lost?", "Do your friends ask you for directions?"] },
  part3: [{ theme: "Finding the way", questions: ["Why are some people better at finding their way than others?", "How have phones changed the way people travel?", "Will people still learn to read maps in the future?"] }, { theme: "Asking for help", questions: ["Why do some people find it hard to ask strangers for help?", "Are people in big cities less helpful than people in small towns?", "How can cities be made easier for visitors?"] }],
});
