# A320neo Climb Study: Project Workflow

**Research question:** How does target climb IAS affect time and fuel use from 10,000 ft to FL350 in a simulated ToLiss A320neo at about 50.8 t?

`Question → Design → Pilot → Data collection → Processing → Analysis → Physics → Validation → Report`

| Step | What I will do | Main output |
|---|---|---|
| 1. Define the question | Set the aircraft, mass, altitude range, and variables to compare. | Research question and scope |
| 2. Design the experiment | Keep weather and aircraft conditions fixed; change only target IAS. | Research plan and test rules |
| 3. Pilot the setup | Fly 300 KIAS first and check whether the start point, recording, units, and FL350 endpoint work. | Valid pilot log and notes |
| 4. Test repeatability | Repeat 300 KIAS and check whether eight simulated minutes at FL350 and M0.78 cover 100 NM from the start at both 260 and 320 KIAS. | Pilot results and final test protocol |
| 5. Collect formal data | Test the selected IAS range with at least two valid runs per setting. | Raw X-Plane data |
| 6. Process the data | Review each flight in dataReader, retain the original log and save a summary for the climb and the common distance. | Climb and fixed-distance results |
| 7. Analyse the results | Compare repeated runs against 300 KIAS and plot the time–fuel Pareto frontier for each interval. | Tables and result charts |
| 8. Explain the physics | Use TAS, climb rate, Mach transition, drag, and energy changes to explain the trends. | Physics discussion |
| 9. Check credibility | Compare the magnitude with suitable public data and state simulation limits. | Validation and limitations |
| 10. Report and present | Write the EPQ, review the figures and conclusion, and prepare the presentation. | Final report and presentation |

The 300 KIAS pilot log ended 30.45 NM short of 100 NM. A 320 KIAS log covered the full distance. I still need to check repeatability and distance coverage across the planned speed range.

**Controls:** one variable per test, original logs retained, and every result linked to a recorded flight.

Full research plan: [研究方案.md](研究方案.md)
