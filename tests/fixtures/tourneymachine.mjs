export const TM_REF={ key:'tm:tourney:division', tournamentId:'tourney', divisionId:'division', providerTeamId:'fixture-source' };
export const teams={ w:['fixture-source','Sample Stars 10u'], a:['a','A &amp; B Aces'], b:['b','B Team'], c:['c','C Team'], d:['d','D Team'], e:['e','E Team'] };

export function scheduleRow({no,id=no,date='20260725',time='9:30 AM',venue='Example Park - North',top=teams.w,bot=teams.a,s1='',s2='',attrs=''}) {
  return `<tr data-gameid="${id}" ${attrs} class="extra schedule_row date_${date} team_${top[0]} team_${bot[0]}">
    <td>${no}</td><td><div class="schedule_row_date">hidden date</div>${time}</td><td>${venue}</td>
    <td data-teamid="${top[0]}">${top[1]}<br><span></span></td><td>${s1}</td><td>${s2}</td>
    <td data-teamid="${bot[0]}">${bot[1]}<br><span></span></td><td></td></tr>`;
}
export function standingsTable(records={}) {
  const rows=Object.values(teams).map(([id,name])=>{const r=records[id]||[0,0,0];return `<tr><td><a href="Team.aspx?IDTournament=tourney&amp;IDDivision=division&amp;IDTeam=${id}">${name}</a></td><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`}).join('');
  return `<table class="tournamentResultsTable"><thead><tr><th>Team</th><th>W</th><th>L</th><th>T</th></tr></thead><tbody>${rows}</tbody></table>`;
}
export function divisionHtml({scores={},assigned=false,extra='',omit=null}={}) {
  const r=(no,top,bot,date='20260725',time='9:30 AM',venue='Example Park - North') => no===omit?'':scheduleRow({no,id:`id-${no}`,date,time,venue,top,bot,s1:scores[no]?.[0]??'',s2:scores[no]?.[1]??''});
  const seed=n=>['',`Pool A ${n}${n===1?'st':n===2?'nd':n===3?'rd':'th'} Place`];
  const feed=(kind,n)=>['',`Bracket ${kind} B${n}`];
  const bracketAssigned = assigned ? {B1:[teams.c,teams.e],B2:[teams.d,teams.a]} : {};
  return `<html><table><tr><td>decorative</td></tr></table>${standingsTable(scores._records)}<table class="tournamentResultsTable">${
    r('P1',teams.w,teams.a)+r('P2',teams.b,teams.c,'20260725','11:00 AM')+r('P3',teams.d,teams.e,'20260725','1:30 PM')+
    r('B1',...(bracketAssigned.B1||[seed(3),seed(6)]),'20260726','8:00 AM','Example Park - South')+
    r('B2',...(bracketAssigned.B2||[seed(4),seed(5)]),'20260726','8:00 AM')+
    r('B3',feed('Winner',1),seed(1),'20260726','9:30 AM')+r('B4',feed('Winner',2),seed(2),'20260726','9:30 AM')+
    r('B6',feed('Loser',1),feed('Loser',2),'20260726','11:00 AM')+
    r('B5',feed('Winner',3),feed('Winner',4),'20260726','12:30 PM')+
    r('B7',feed('Loser',3),feed('Loser',4),'20260726','12:30 PM')+
    r('B8',feed('Winner',6),feed('Winner',7),'20260726','2:00 PM')
  }</table>${extra}</html>`;
}
