// Stand for rootmortars (never publish). Flag -rmGradFire, dedicated server only.
// Launches every BM-21 rocket prefab of the server set at fixed elevations from a fixed altitude and prints, for each
// shot, where the rocket crosses the launch altitude again on the way down (= table range at equal heights), the time
// of flight, the angle of impact, the apex and the lateral drift.
// -rmGradWind=<m/s> overrides the weather wind (blowing towards +X, i.e. from the left of the shot) for the whole run.
// -rmGradAlt=<m> launch altitude (default 1000 above sea level).
// -rmGradReps=<n> shots per prefab and angle (default 2).
class RM_StandGradFire
{
	static ref RM_StandGradFire s_Inst;

	ref array<ResourceName> m_aPrefabs = {
		"{E4CB7FA8BE76F9EB}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_9M22_HE_LR.et",
		"{62CA2F74398B2377}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_9M22_HE_SR.et",
		"{916E2BBD58EB0190}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_9M22_HE.et",
		"{091F44FE3586331F}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_9M43_Smoke_LR.et",
		"{8F1E1422B27BE983}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_9M43_Smoke_SR.et",
		"{F2D80B5AFD4841E3}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_9M43_Smoke.et",
		"{23994F81826738E6}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_3M16_AP_RemoteMine_LR.et",
		"{A5981F5D059AE27A}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_3M16_AP_RemoteMine_SR.et",
		"{C572C03F5C7BCE11}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_3M16_AP_RemoteMine.et",
		"{ECF02D1D7A867DFF}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_9M28K_AT_RemoteMine_LR.et",
		"{6AF17DC1FD7BA763}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_9M28K_AT_RemoteMine_SR.et",
		"{FDEF5F1C92483D72}Prefabs/Weapons/Ammo/BM21/Ammo_Rocket_9M28K_AT_RemoteMine.et",
		"{98EC9C526AFBA282}Prefabs/Weapons/Ammo/Ammo_Shell_82mm_HE_O832DU.et",
		"{33CF1ED0E7B69276}Prefabs/Weapons/Ammo/122mmHE.et"
	};
	ref array<float> m_aAngles = {3, 6, 10, 15, 20, 25, 30, 35, 40, 45};

	ref array<ref Resource> m_aRes = {};
	ref array<IEntity> m_aShots = {};
	ref array<int> m_aShotPrefab = {};
	ref array<float> m_aShotAngle = {};
	ref array<vector> m_aShotStart = {};
	ref array<vector> m_aShotLast = {};
	ref array<float> m_aShotLastT = {};
	ref array<float> m_aShotAt = {};
	ref array<float> m_aShotApex = {};
	ref array<int> m_aShotDone = {};
	ref array<int> m_aShotPlan = {};
	string m_sPlan;

	float m_fWind;
	float m_fWindDir = 90;
	float m_fAlt = 1000;
	int m_iReps = 2;
	int m_iRep;
	int m_iFlying;

	//------------------------------------------------------------------------------------------------
	static void Start()
	{
		s_Inst = new RM_StandGradFire();
		s_Inst.Init();
	}

	//------------------------------------------------------------------------------------------------
	void Init()
	{
		string v;
		if (System.GetCLIParam("rmGradWind", v))
			m_fWind = v.ToFloat();
		if (System.GetCLIParam("rmGradWindDir", v))
			m_fWindDir = v.ToFloat();
		if (System.GetCLIParam("rmGradAlt", v))
			m_fAlt = v.ToFloat();
		System.GetCLIParam("rmGradPlan", m_sPlan);
		if (System.GetCLIParam("rmGradReps", v))
			m_iReps = v.ToInt();

		// PLG re-applies its own wind every 0.5 s: force ours every frame (a frame of PLG wind at most)
		if (System.IsCLIParam("rmGradWind"))
			GetGame().GetCallqueue().CallLater(ForceWind, 0, true);

		foreach (int i, ResourceName name : m_aPrefabs)
		{
			Resource res = Resource.Load(name);
			m_aRes.Insert(res);
			string info = "NOT LOADED";
			if (res && res.IsValid())
			{
				info = "no move component";
				IEntitySource src = res.GetResource().ToEntitySource();
				int count = src.GetComponentCount();
				for (int c = 0; c < count; c++)
				{
					IEntityComponentSource comp = src.GetComponent(c);
					if (!comp.GetClassName().Contains("MoveComponent"))
						continue;

					float wind = -1;
					float thrust = -1;
					float speed = -1;
					float thrustTime = -1;
					float speedVar = -1;
					float disp = -1;
					comp.Get("WindInfluenceMultiplier", wind);
					comp.Get("ThrustForce", thrust);
					comp.Get("InitSpeed", speed);
					comp.Get("ThrustTime", thrustTime);
					comp.Get("InitSpeedVariation", speedVar);
					comp.Get("DispersionMultiplier", disp);
					info = string.Format("%1 wind %2 thrust %3 time %4 v0 %5 v0var %6 disp %7", comp.GetClassName(), wind, thrust, thrustTime, speed, speedVar, disp);
					break;
				}
			}
			Print(string.Format("[RMGRAD] PREFAB %1 %2: %3", i, name, info), LogLevel.NORMAL);
		}

		GetGame().GetCallqueue().CallLater(Fire, 3000, false);
	}

	//------------------------------------------------------------------------------------------------
	void ForceWind()
	{
		ChimeraWorld world = ChimeraWorld.CastFrom(GetGame().GetWorld());
		TimeAndWeatherManagerEntity weather = world.GetTimeAndWeatherManager();
		if (!weather)
			return;

		weather.SetWindSpeedOverride(true, m_fWind);
		weather.SetWindDirectionOverride(true, m_fWindDir);
	}

	//------------------------------------------------------------------------------------------------
	void Fire()
	{
		ChimeraWorld world = ChimeraWorld.CastFrom(GetGame().GetWorld());
		TimeAndWeatherManagerEntity weather = world.GetTimeAndWeatherManager();
		if (weather)
			Print(string.Format("[RMGRAD] rep %1: wind %2 m/s to %3 deg, alt %4", m_iRep, weather.GetWindSpeed(), weather.GetWindDirection(), m_fAlt), LogLevel.NORMAL);

		m_aShots.Clear();
		m_aShotPrefab.Clear();
		m_aShotAngle.Clear();
		m_aShotStart.Clear();
		m_aShotLast.Clear();
		m_aShotLastT.Clear();
		m_aShotAt.Clear();
		m_aShotApex.Clear();
		m_aShotDone.Clear();
		m_aShotPlan.Clear();
		if (!m_sPlan.IsEmpty())
		{
			FirePlan();
			return;
		}

		float now = GetGame().GetWorld().GetWorldTime() / 1000;
		int slot;
		foreach (int i, Resource res : m_aRes)
		{
			if (!res || !res.IsValid())
				continue;

			foreach (float angle : m_aAngles)
			{
				vector start = Vector(500 + slot * 25, m_fAlt, 300);
				slot++;
				float rad = angle * Math.DEG2RAD;
				vector dir = Vector(0, Math.Sin(rad), Math.Cos(rad));
				EntitySpawnParams params = new EntitySpawnParams();
				params.TransformMode = ETransformMode.WORLD;
				Math3D.DirectionAndUpMatrix(dir, vector.Up, params.Transform);
				params.Transform[3] = start;
				IEntity projectile = GetGame().SpawnEntityPrefab(res, GetGame().GetWorld(), params);
				if (!projectile)
				{
					Print(string.Format("[RMGRAD] prefab %1 did not spawn", i), LogLevel.WARNING);
					continue;
				}

				ProjectileMoveComponent move = ProjectileMoveComponent.Cast(projectile.FindComponent(ProjectileMoveComponent));
				if (!move)
				{
					Print(string.Format("[RMGRAD] prefab %1 has no ProjectileMoveComponent", i), LogLevel.WARNING);
					continue;
				}

				move.Launch(dir, vector.Zero, 1, projectile, null, null, null, null);
				m_aShots.Insert(projectile);
				m_aShotPrefab.Insert(i);
				m_aShotAngle.Insert(angle);
				m_aShotStart.Insert(start);
				m_aShotLast.Insert(start);
				m_aShotLastT.Insert(now);
				m_aShotAt.Insert(now);
				m_aShotApex.Insert(start[1]);
				m_aShotDone.Insert(0);
				m_aShotPlan.Insert(-1);
			}
		}
		Print(string.Format("[RMGRAD] launched %1", m_aShots.Count()), LogLevel.NORMAL);
		GetGame().GetCallqueue().CallLater(Track, 1, true);
	}

	//------------------------------------------------------------------------------------------------
	//! -rmGradPlan="prefab,elevDeg,azDeg;..." : one shot each; az 0 = +Z (north), 90 = +X (east)
	void FirePlan()
	{
		float now = GetGame().GetWorld().GetWorldTime() / 1000;
		array<string> shots = {};
		m_sPlan.Split(";", shots, true);
		foreach (int n, string shot : shots)
		{
			array<string> f = {};
			shot.Split(",", f, true);
			if (f.Count() < 3)
				continue;

			int i = f[0].ToInt();
			float el = f[1].ToFloat() * Math.DEG2RAD;
			float az = f[2].ToFloat() * Math.DEG2RAD;
			Resource res = m_aRes[i];
			int row = n / 38;
			int col = n - row * 38;
			vector start = Vector(500 + col * 300, m_fAlt, 500 + row * 300);
			vector dir = Vector(Math.Sin(az) * Math.Cos(el), Math.Sin(el), Math.Cos(az) * Math.Cos(el));
			EntitySpawnParams params = new EntitySpawnParams();
			params.TransformMode = ETransformMode.WORLD;
			if (System.IsCLIParam("rmGradAngles"))
			{
				// yaw/pitch/roll the way a muzzle is oriented; launch along the matrix forward
				Math3D.AnglesToMatrix(Vector(f[2].ToFloat(), f[1].ToFloat(), 0), params.Transform);
				dir = params.Transform[2];
			}
			else
			{
				Math3D.DirectionAndUpMatrix(dir, vector.Up, params.Transform);
			}
			params.Transform[3] = start;
			vector side = params.Transform[0];
			vector upv = params.Transform[1];
			Print(string.Format("[RMGRAD] plan %1 dir %2 side %3 up %4 |side| %5", n, dir, side, upv, side.Length()), LogLevel.NORMAL);
			IEntity projectile = GetGame().SpawnEntityPrefab(res, GetGame().GetWorld(), params);
			if (!projectile)
				continue;

			ProjectileMoveComponent move = ProjectileMoveComponent.Cast(projectile.FindComponent(ProjectileMoveComponent));
			move.Launch(dir, vector.Zero, 1, projectile, null, null, null, null);
			m_aShots.Insert(projectile);
			m_aShotPrefab.Insert(i);
			m_aShotAngle.Insert(f[1].ToFloat());
			m_aShotStart.Insert(start);
			m_aShotLast.Insert(start);
			m_aShotLastT.Insert(now);
			m_aShotAt.Insert(now);
			m_aShotApex.Insert(start[1]);
			m_aShotDone.Insert(0);
			m_aShotPlan.Insert(n);
		}
		Print(string.Format("[RMGRAD] plan launched %1", m_aShots.Count()), LogLevel.NORMAL);
		GetGame().GetCallqueue().CallLater(Track, 1, true);
	}

	//------------------------------------------------------------------------------------------------
	void Track()
	{
		float now = GetGame().GetWorld().GetWorldTime() / 1000;
		bool flying;
		foreach (int s, IEntity projectile : m_aShots)
		{
			if (m_aShotDone[s] != 0)
				continue;

			float flown = now - m_aShotAt[s];
			if (!projectile || projectile.IsDeleted())
			{
				m_aShotDone[s] = 2;
				vector lastGone = m_aShotLast[s];
				vector startGone = m_aShotStart[s];
				Print(string.Format("[RMGRAD] GONE p %1 a %2 t %3 at x %4 y %5 z %6", m_aShotPrefab[s], m_aShotAngle[s], flown, lastGone[0] - startGone[0], lastGone[1], lastGone[2] - startGone[2]), LogLevel.NORMAL);
				continue;
			}

			vector pos = projectile.GetOrigin();
			vector start = m_aShotStart[s];
			vector last = m_aShotLast[s];
			float lastT = m_aShotLastT[s];
			if (pos[1] > m_aShotApex[s])
				m_aShotApex[s] = pos[1];

			if (flown > 0.5 && pos[1] < start[1] && last[1] >= start[1])
			{
				float k = (last[1] - start[1]) / (last[1] - pos[1]);
				float hx = last[0] + k * (pos[0] - last[0]) - start[0];
				float hz = last[2] + k * (pos[2] - last[2]) - start[2];
				float tof = lastT + k * (now - lastT) - m_aShotAt[s];
				float dh = Math.Sqrt((pos[0] - last[0]) * (pos[0] - last[0]) + (pos[2] - last[2]) * (pos[2] - last[2]));
				float impact = Math.Atan2(last[1] - pos[1], dh) * Math.RAD2DEG;
				m_aShotDone[s] = 1;
				Print(string.Format("[RMGRAD] HIT rep %1 p %2 a %3 range %4 lateral %5 tof %6 impact %7 apex %8 plan %9", m_iRep, m_aShotPrefab[s], m_aShotAngle[s], hz, hx, tof, impact, m_aShotApex[s] - start[1], m_aShotPlan[s]), LogLevel.NORMAL);
				SCR_EntityHelper.DeleteEntityAndChildren(projectile);
				continue;
			}

			if (flown > 95)
			{
				m_aShotDone[s] = 3;
				Print(string.Format("[RMGRAD] TIMEOUT p %1 a %2 y %3 z %4", m_aShotPrefab[s], m_aShotAngle[s], pos[1], pos[2] - start[2]), LogLevel.NORMAL);
				continue;
			}

			m_aShotLast[s] = pos;
			m_aShotLastT[s] = now;
			flying = true;
		}

		if (flying)
			return;

		GetGame().GetCallqueue().Remove(Track);
		m_iRep++;
		if (m_iRep < m_iReps)
		{
			GetGame().GetCallqueue().CallLater(Fire, 2000, false);
			return;
		}

		Print("[RMGRAD] DONE", LogLevel.NORMAL);
		GetGame().RequestClose();
	}
}

modded class SCR_BaseGameMode
{
	//------------------------------------------------------------------------------------------------
	protected override void OnGameStart()
	{
		super.OnGameStart();
		if (Replication.IsServer() && System.IsCLIParam("rmGradFire"))
			GetGame().GetCallqueue().CallLater(RM_StandGradFire.Start, 8000, false);
	}
}
